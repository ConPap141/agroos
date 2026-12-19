import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UpdateMeInput, UpdateMeSchema } from '@agroos/shared';
import { CurrentUser } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { DbService } from '../db/db.service';

function toMe(r: Record<string, any>, aal: string) {
  return {
    id: r.id,
    email: r.email,
    fullName: r.full_name,
    locale: r.locale,
    areaUnit: r.area_unit,
    mfa: aal === 'aal2',
    /** The API refuses this user's password-only sign-ins. */
    mfaEnabled: r.mfa_enabled === true,
    createdAt: r.created_at,
  };
}

@Injectable()
export class UsersService {
  constructor(private readonly db: DbService) {}

  get(user: AuthUser) {
    return this.db.tx({ userId: user.id }, async (c) => {
      const { rows } = await c.query('SELECT * FROM users WHERE id = $1', [user.id]);
      return toMe(rows[0], user.aal);
    });
  }

  update(user: AuthUser, input: UpdateMeInput) {
    const columns = { fullName: 'full_name', locale: 'locale', areaUnit: 'area_unit' } as const;
    const sets: string[] = [];
    const params: unknown[] = [user.id];
    for (const [key, column] of Object.entries(columns) as [keyof UpdateMeInput, string][]) {
      if (input[key] !== undefined) {
        params.push(input[key]);
        sets.push(`${column} = $${params.length}`);
      }
    }
    if (sets.length === 0) return this.get(user);
    return this.db.tx({ userId: user.id }, async (c) => {
      const { rows } = await c.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
      return toMe(rows[0], user.aal);
    });
  }

  /**
   * Switch the API's two-step requirement on (after verifying an authenticator) or off (before
   * removing it in Supabase). Needs a two-step (aal2) sign-in, so a stolen password alone can
   * do neither.
   */
  setMfa(user: AuthUser, enabled: boolean) {
    if (user.aal !== 'aal2') {
      throw new ForbiddenException({ message: 'Two-step verification required', code: 'mfa_required' });
    }
    return this.db.tx({ userId: user.id }, async (c) => {
      await c.query('UPDATE users SET mfa_enabled = $2 WHERE id = $1', [user.id, enabled]);
    });
  }
}

@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  get(@CurrentUser() user: AuthUser) {
    return this.users.get(user);
  }

  @Patch()
  @ZodApiBody(UpdateMeSchema)
  update(@CurrentUser() user: AuthUser, @Body(new ZodPipe(UpdateMeSchema)) body: UpdateMeInput) {
    return this.users.update(user, body);
  }

  /** From now on, refuse this user's password-only sign-ins. Needs a two-step sign-in. */
  @Post('mfa')
  @HttpCode(204)
  enableMfa(@CurrentUser() user: AuthUser) {
    return this.users.setMfa(user, true);
  }

  /** Stop requiring two-step sign-ins. Needs a two-step sign-in. */
  @Delete('mfa')
  @HttpCode(204)
  disableMfa(@CurrentUser() user: AuthUser) {
    return this.users.setMfa(user, false);
  }
}
