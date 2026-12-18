import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CancelTaskInput,
  CancelTaskSchema,
  CompleteTaskInput,
  CompleteTaskSchema,
  CreateTaskInput,
  CreateTaskSchema,
  TaskQuery,
  TaskQuerySchema,
  UpdateTaskInput,
  UpdateTaskSchema,
} from '@agroos/shared';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { TasksService } from './tasks.service';

/** Planned work. Uses the activity permissions: whoever can record work can plan and close it. */
@ApiTags('tasks')
@ApiBearerAuth()
@Controller('organizations/:orgId')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get('tasks')
  @RequirePermission('activity:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(TaskQuerySchema)) q: TaskQuery) {
    return this.tasks.list(user.id, tenant, q);
  }

  @Get('tasks/:taskId')
  @RequirePermission('activity:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('taskId', ParseUUIDPipe) id: string) {
    return this.tasks.get(user.id, tenant, id);
  }

  @Post('tasks')
  @RequirePermission('activity:write')
  @ZodApiBody(CreateTaskSchema)
  create(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreateTaskSchema)) body: CreateTaskInput) {
    return this.tasks.create(actor, tenant, body);
  }

  @Patch('tasks/:taskId')
  @RequirePermission('activity:write')
  @ZodApiBody(UpdateTaskSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('taskId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateTaskSchema)) body: UpdateTaskInput,
  ) {
    return this.tasks.update(actor, tenant, id, body);
  }

  @Post('tasks/:taskId/complete')
  @HttpCode(200)
  @RequirePermission('activity:write')
  @ZodApiBody(CompleteTaskSchema)
  complete(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('taskId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CompleteTaskSchema)) body: CompleteTaskInput,
  ) {
    return this.tasks.complete(actor, tenant, id, body);
  }

  @Post('tasks/:taskId/cancel')
  @HttpCode(200)
  @RequirePermission('activity:write')
  @ZodApiBody(CancelTaskSchema)
  cancel(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('taskId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CancelTaskSchema)) body: CancelTaskInput,
  ) {
    return this.tasks.cancel(actor, tenant, id, body);
  }
}
