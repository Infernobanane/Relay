import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Req,
  ForbiddenException,
  BadRequestException,
  BadGatewayException,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  apiProvider,
  openAiModels,
  openAiModel,
  catalog,
  liveProvider,
  type LiveProvider,
} from '../../../../libs/contracts/providers.ts';
import {
  keyChange,
  discover,
  bindMcp,
  mcpBinding,
  integrationStatus,
} from '../../../../libs/contracts/integrations.ts';
import { providerConnections, projectConnections, priceVersions } from '../../../../libs/db/schema.ts';
import { checkId, ensureLead, projectRole, conflict } from '../access/permissions.ts';
import { db, type Transaction } from '../database.ts';
import { notifyAgents } from '../chat/live.ts';
import { activePrice, lockBook } from '../billing/ledger.ts';
import { requireUser } from '../identity/auth.ts';
import { openCredentials } from '../identity/credentials.ts';
import { keep, forget } from '../identity/secrets.ts';
import { serverInfo, builtin } from '../mcp/server/config.ts';
import { endpoint } from '../mcp/network.ts';
import { credential, grant, keyVersion, serverKey, gateway } from './connection.ts';
import { discoverTools, matches } from './mcp.ts';

async function owner(req: Request) {
  const person = await requireUser(req);
  if (!person.owner) throw new ForbiddenException();
  return person;
}
async function inspect(data: { url: string; token: string }) {
  try {
    return await discoverTools(endpoint(data.url, data.token, true));
  } catch {
    throw new BadGatewayException();
  }
}

async function change(
  userId: string,
  projectId: string,
  provider: LiveProvider,
  update?: (tx: Transaction) => Promise<void>,
) {
  if (provider !== 'mcp' && serverKey(provider)) conflict();
  const affected = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${checkId(projectId)}))`);
    ensureLead(await projectRole(userId, projectId, tx));
    await lockBook(tx, 'live');
    // Credentials are instance-wide. Rotate grants and retire quotes before reuse.
    const rows = await tx
      .update(projectConnections)
      .set({ enabled: false, grantId: sql`gen_random_uuid()` })
      .where(eq(projectConnections.connection, provider))
      .returning({ id: projectConnections.projectId });
    await tx
      .update(priceVersions)
      .set({ retiredAt: new Date() })
      .where(and(eq(priceVersions.provider, provider), isNull(priceVersions.retiredAt)));
    if (update) {
      await update(tx);
      await tx.insert(providerConnections).values({ key: provider }).onConflictDoNothing();
      await tx
        .insert(projectConnections)
        .values({ projectId, connection: provider })
        .onConflictDoUpdate({
          target: [projectConnections.projectId, projectConnections.connection],
          set: { enabled: true, grantId: randomUUID() },
        });
    } else await forget(tx, provider === 'mcp' ? 'provider:mcp' : 'api:' + provider);
    return rows;
  });
  for (const id of new Set([projectId, ...affected.map((p) => p.id)])) notifyAgents(id);
  return { ok: true };
}
@Controller('api/v1/integrations')
export class IntegrationsController {
  @Get(':projectId')
  async status(@Req() req: Request, @Param('projectId') projectId: string) {
    const person = await owner(req);
    return db.transaction(async (tx) => {
      ensureLead(await projectRole(person.id, projectId, tx));
      const connections = [];
      for (const key of liveProvider.options) {
        const configured = !!(await keyVersion(tx, key));
        connections.push({
          key,
          configured,
          source: !configured ? 'none' : key !== 'mcp' && serverKey(key) ? 'server' : 'relay',
          enabled: !!(await grant(tx, projectId, key)),
          priced: !!(await activePrice(tx, 'live', key)),
        });
      }
      return integrationStatus.parse({
        connections,
        target: (await gateway(tx)) ?? null,
        server: serverInfo ? { resource: serverInfo.resource, builtin } : null,
      });
    });
  }
  @Post('key')
  async set(@Req() req: Request, @Body() body: unknown) {
    const person = await owner(req);
    const data = keyChange.parse(await openCredentials(body, 'integrations/key'));
    return change(person.id, data.projectId, data.provider, (tx) =>
      keep(tx, 'api:' + data.provider, data.secret),
    );
  }
  @Delete(':projectId/:provider')
  async remove(
    @Req() req: Request,
    @Param('projectId') project: string,
    @Param('provider') key: string,
  ) {
    return change((await owner(req)).id, project, liveProvider.parse(key));
  }
  @Post('openai/models')
  async models(@Req() req: Request) {
    await owner(req);
    const { value, version } = await db.transaction(async (tx) => {
      await lockBook(tx, 'live');
      return { value: await credential(tx, 'openai'), version: await keyVersion(tx, 'openai') };
    });
    if (!value || !version) throw new BadRequestException();
    try {
      const result = await fetch('https://api.openai.com/v1/models', {
        headers: new Headers({ Authorization: 'Bearer ' + value }),
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      });
      if (!result.ok) throw new Error();
      const { data } = z
        .object({ data: z.array(z.object({ id: z.string() })) })
        .parse(await result.json());
      const models = openAiModels
        .min(1)
        .parse(
          [...new Set(data.map((m) => m.id).filter((id) => openAiModel.safeParse(id).success))]
            .sort()
            .slice(0, 500),
        );
      await keep(db, 'api:models:' + version, models, new Date(Date.now() + 3600000));
      return models;
    } catch {
      throw new BadGatewayException();
    }
  }

  @Post('test/:provider')
  async test(@Req() req: Request, @Param('provider') key: string) {
    const provider = apiProvider.parse(key);
    if (provider === 'openai') {
      await this.models(req);
      return { ok: true };
    }
    await owner(req);
    const value = await db.transaction((tx) => credential(tx, provider));
    if (!value) throw new BadRequestException();
    const model = catalog[provider].model;
    const url = {
      anthropic: 'https://api.anthropic.com/v1/models/',
      gemini: 'https://generativelanguage.googleapis.com/v1beta/models/',
    }[provider];
    const headers = new Headers();
    if (provider === 'gemini') headers.set('x-goog-api-key', value);
    else {
      headers.set('x-api-key', value);
      headers.set('anthropic-version', '2023-06-01');
    }
    try {
      const result = await fetch(url + model, {
        headers,
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      });
      await result.body?.cancel();
      if (!result.ok) throw new Error();
      return { ok: true };
    } catch {
      throw new BadGatewayException();
    }
  }
  @Post('discover')
  async tools(@Req() req: Request, @Body() body: unknown) {
    await owner(req);
    return inspect(discover.parse(await openCredentials(body, 'integrations/discover')));
  }
  @Post('mcp')
  async bind(@Req() req: Request, @Body() body: unknown) {
    const person = await owner(req);
    const data = bindMcp.parse(await openCredentials(body, 'integrations/mcp'));
    const binding = mcpBinding.strip().parse(data);
    if (!(await inspect(binding)).some((tool) => matches(tool, binding))) conflict();
    return change(person.id, data.projectId, 'mcp', async (tx) => {
      await keep(tx, 'provider:mcp', binding);
      const version = await keyVersion(tx, 'mcp');
      if (!version) throw new BadRequestException();
      await tx.insert(priceVersions).values({
        book: 'live',
        provider: 'mcp',
        model: catalog.mcp.model,
        source: [binding.url, binding.tool, binding.model].filter(Boolean).join(' · '),
        keyVersion: version,
        inputRate: binding.perCall,
        outputRate: '0',
        cachedRate: '0',
        maxOutput: catalog.mcp.maxOutput,
        validUntil: new Date(Date.now() + 90 * 86400000),
      });
    });
  }
}
