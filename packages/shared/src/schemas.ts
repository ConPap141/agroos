import { z } from 'zod';
import { AREA_UNITS } from './units';
import { SYSTEM_ROLES } from './permissions';

/** Request schemas shared by API (validation) and clients (forms). */

export const LocaleSchema = z.enum(['el', 'en']);

export const UpdateMeSchema = z
  .object({
    fullName: z.string().trim().min(1).max(200).optional(),
    locale: LocaleSchema.optional(),
    areaUnit: z.enum(AREA_UNITS).optional(),
  })
  .strict();
export type UpdateMeInput = z.infer<typeof UpdateMeSchema>;

const CurrencySchema = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 currency code');
const CountrySchema = z.string().regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2 country code');

export const CreateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(200),
    taxId: z.string().trim().max(50).optional(),
    countryCode: CountrySchema.default('GR'),
    defaultCurrency: CurrencySchema.default('EUR'),
    defaultLocale: LocaleSchema.default('el'),
  })
  .strict();
export type CreateOrganizationInput = z.infer<typeof CreateOrganizationSchema>;

export const UpdateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(200).optional(),
    taxId: z.string().trim().max(50).nullable().optional(),
    defaultCurrency: CurrencySchema.optional(),
    defaultLocale: LocaleSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateOrganizationInput = z.infer<typeof UpdateOrganizationSchema>;

export const RoleKeySchema = z.enum(SYSTEM_ROLES);

export const CreateInvitationSchema = z
  .object({
    email: z.email().max(320).transform((e) => e.toLowerCase()),
    role: RoleKeySchema,
  })
  .strict();
export type CreateInvitationInput = z.infer<typeof CreateInvitationSchema>;

export const AcceptInvitationSchema = z
  .object({
    token: z.string().min(20).max(200),
  })
  .strict();

export const UpdateMembershipSchema = z
  .object({
    role: RoleKeySchema.optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .strict()
  .refine((v) => v.role !== undefined || v.status !== undefined, 'role or status is required');
export type UpdateMembershipInput = z.infer<typeof UpdateMembershipSchema>;

export const AuditQuerySchema = z.object({
  entityType: z.string().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});
