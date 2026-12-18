import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AdviceMessageInput,
  AdviceMessageSchema,
  AdviceQuery,
  AdviceQuerySchema,
  AdviceStatusInput,
  AdviceStatusSchema,
  AdviceToTaskInput,
  AdviceToTaskSchema,
  CreateAdviceInput,
  CreateAdviceSchema,
  UpdateAdviceInput,
  UpdateAdviceSchema,
} from '@agroos/shared';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { AdviceService } from './advice.service';

@ApiTags('advice')
@ApiBearerAuth()
@Controller('organizations/:orgId/advice')
export class AdviceController {
  constructor(private readonly advice: AdviceService) {}

  @Get()
  @RequirePermission('activity:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(AdviceQuerySchema)) q: AdviceQuery) {
    return this.advice.list(user.id, tenant, q);
  }

  @Post()
  @RequirePermission('advice:write')
  @ZodApiBody(CreateAdviceSchema)
  create(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreateAdviceSchema)) body: CreateAdviceInput) {
    return this.advice.create(actor, tenant, body);
  }

  @Get(':adviceId')
  @RequirePermission('activity:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('adviceId', ParseUUIDPipe) id: string) {
    return this.advice.get(user.id, tenant, id);
  }

  @Patch(':adviceId')
  @RequirePermission('advice:write')
  @ZodApiBody(UpdateAdviceSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('adviceId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateAdviceSchema)) body: UpdateAdviceInput,
  ) {
    return this.advice.update(actor, tenant, id, body);
  }

  @Post(':adviceId/status')
  @HttpCode(200)
  @RequirePermission('activity:write')
  @ZodApiBody(AdviceStatusSchema)
  status(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('adviceId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AdviceStatusSchema)) body: AdviceStatusInput,
  ) {
    return this.advice.setStatus(actor, tenant, id, body);
  }

  @Post(':adviceId/messages')
  @RequirePermission('activity:write')
  @ZodApiBody(AdviceMessageSchema)
  message(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('adviceId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AdviceMessageSchema)) body: AdviceMessageInput,
  ) {
    return this.advice.addMessage(actor, tenant, id, body);
  }

  @Post(':adviceId/task')
  @RequirePermission('activity:write')
  @ZodApiBody(AdviceToTaskSchema)
  task(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('adviceId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AdviceToTaskSchema)) body: AdviceToTaskInput,
  ) {
    return this.advice.toTask(actor, tenant, id, body);
  }
}
