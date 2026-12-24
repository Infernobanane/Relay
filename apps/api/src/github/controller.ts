import {
  ServiceUnavailableException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import {
  createBinding,
  githubStatus,
  restrictBinding,
  references,
} from '../../../../libs/contracts/github.ts';
import { repositoryBindings as bindings, jobs, runSteps, messages } from '../../../../libs/db/schema.ts';
import {
  channelAccess,
  checkId,
  conflict,
  ensureLead,
  ensureWriter,
  one,
} from '../access/permissions.ts';
import { lockChannel } from '../chat/append-message.ts';
import { db } from '../database.ts';
import { requireUser } from '../identity/auth.ts';
import { access, guarded, options, repo, rememberCheck } from './access.ts';
import { configured, connect } from './client.ts';

@Controller('api/v1/channels/:channelId/github')
export class GithubController {
  @Get()
  async list(@Req() req: Request, @Param('channelId') channelId: string) {
    const person = await requireUser(req);
    ensureWriter((await channelAccess(person.id, channelId)).role);
    const available = configured(options);
    const query = () =>
      db.select().from(bindings).where(eq(bindings.channelId, channelId)).orderBy(bindings.createdAt);
    const rows = await query();
    const allowed = new Map(
      await Promise.all(
        rows.map(
          async (row) =>
            [
              row.id,
              available &&
                (await repo(row).then(
                  () => row.version,
                  () => false,
                )),
            ] as const,
        ),
      ),
    );
    const { role } = await channelAccess(person.id, channelId);
    ensureWriter(role);
    const current = await query();
    return githubStatus.parse({
      configured: available,
      bindings: current
        .filter((r) => allowed.get(r.id) === r.version)
        .map(({ id, repository, branch, paths, external, version }) => ({
          id,
          repository,
          branch,
          paths,
          external,
          version,
        })),
      unavailable:
        role === 'lead'
          ? current
              .filter((r) => allowed.get(r.id) !== r.version)
              .map(({ id, version }) => ({ id, version }))
          : [],
    });
  }

  @Post()
  async create(@Req() req: Request, @Param('channelId') channelId: string, @Body() body: unknown) {
    const person = await requireUser(req);
    if (!person.owner) throw new ForbiddenException();
    ensureLead((await channelAccess(person.id, channelId)).role);
    const data = createBinding.parse(body);
    const target = await guarded(async () => {
      const remote = await connect(options, data);
      await remote.head(data.branch);
      return { repository: remote.repository, repositoryId: String(remote.repositoryId) };
    });
    await db.transaction(async (tx) => {
      await lockChannel(tx, channelId);
      const { role, projectId } = await channelAccess(person.id, channelId, tx);
      ensureLead(role);
      if (
        (await tx.select({ id: bindings.id }).from(bindings).where(eq(bindings.channelId, channelId)))
          .length >= 6
      )
        conflict();
      await tx.insert(bindings).values({
        ...data,
        ...target,
        installationId: String(data.installationId),
        userId: person.id,
        channelId,
        projectId,
      });
    });
    return { ok: true };
  }

  @Patch(':id')
  async restrict(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req);
    const data = restrictBinding.parse(body);
    // Revocation also works offline. A partial edit must not reveal hidden paths.
    if (data.paths.length) {
      ensureLead((await channelAccess(person.id, channelId)).role);
      const row = one(
        await db
          .select()
          .from(bindings)
          .where(and(eq(bindings.id, checkId(id)), eq(bindings.channelId, channelId))),
      );
      await repo(row);
    }
    await db.transaction(async (tx) => {
      await lockChannel(tx, checkId(channelId));
      ensureLead((await channelAccess(person.id, channelId, tx)).role);
      const match = and(eq(bindings.id, checkId(id)), eq(bindings.channelId, channelId));
      const row = one(await tx.select().from(bindings).where(match));
      if (data.version !== row.version) conflict();
      if ((data.external && !row.external) || data.paths.some((path) => !row.paths.includes(path)))
        throw new ForbiddenException();
      if (!data.paths.length) await tx.delete(bindings).where(match);
      else
        await tx
          .update(bindings)
          .set({ ...data, version: row.version + 1, updatedAt: new Date() })
          .where(match);
    });
    return { ok: true };
  }

  @Get('references/:jobId')
  async references(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('jobId') jobId: string,
  ) {
    const person = await requireUser(req);
    ensureWriter((await channelAccess(person.id, channelId)).role);
    const pin = one(
      await db
        .select({ pin: runSteps.github })
        .from(jobs)
        .innerJoin(runSteps, eq(runSteps.id, jobs.stepId))
        .innerJoin(messages, eq(messages.jobId, jobs.id))
        .where(
          and(
            eq(jobs.id, checkId(jobId)),
            eq(jobs.channelId, channelId),
            eq(messages.channelId, channelId),
            eq(jobs.state, 'succeeded'),
          ),
        ),
    ).pin;
    if (!pin) throw new ForbiddenException();
    const row = await access(db, channelId, pin);
    let head: string | undefined;
    try {
      const remote = await repo(row);
      head = await guarded(() => remote.head(row.branch));
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
    }
    ensureWriter((await channelAccess(person.id, channelId)).role);
    const current = await access(db, channelId, pin);
    if (!head)
      return references.parse({
        state: 'unknown',
        checkedAt: current.checkedAt.toISOString(),
        files: [],
      });
    return references.parse({
      checkedAt: await rememberCheck(db, channelId, pin),
      state: head === pin.commit ? 'current' : 'changed',
      files: pin.files.map(({ path, from, to }) => ({
        repository: row.repository,
        commit: pin.commit,
        path,
        from,
        to,
      })),
    });
  }
}
