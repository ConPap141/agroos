import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { StockMovementInput, StockMovementSchema } from '@agroos/shared';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { InventoryService } from './inventory.service';

/** Stock book. Uses the activity permissions: whoever can record work can receive and count stock. */
@ApiTags('inventory')
@ApiBearerAuth()
@Controller('organizations/:orgId')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('stock')
  @RequirePermission('activity:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.inventory.list(user.id, tenant);
  }

  @Get('products/:productId/stock')
  @RequirePermission('activity:read')
  movements(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('productId', ParseUUIDPipe) id: string) {
    return this.inventory.movements(user.id, tenant, id);
  }

  @Post('products/:productId/stock-movements')
  @HttpCode(201)
  @RequirePermission('activity:write')
  @ZodApiBody(StockMovementSchema)
  add(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('productId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(StockMovementSchema)) body: StockMovementInput,
  ) {
    return this.inventory.addMovement(actor, tenant, id, body);
  }
}
