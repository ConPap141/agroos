/**
 * Permission keys. Single source of truth shared by API, web and mobile.
 * The database seed (migration 004) must match ROLE_PERMISSIONS exactly;
 * a test enforces this.
 */
export const PERMISSIONS = [
  'org:read',
  'org:manage',
  'billing:manage',
  'members:read',
  'members:manage',
  'audit:read',
  'farm:read',
  'farm:write',
  'parcel:read',
  'parcel:write',
  'crop:read',
  'crop:write',
  'plant:read',
  'plant:write',
  'activity:read',
  'activity:write',
  'passport:read',
  'passport:share',
  'document:read',
  'document:write',
  'document:sensitive',
  'advice:write',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** System roles available in every organization. */
export const SYSTEM_ROLES = [
  'owner',
  'farm_manager',
  'farmer',
  'agronomist',
  'employee',
  'external_collaborator',
  'read_only',
] as const;

export type SystemRole = (typeof SYSTEM_ROLES)[number];

const ALL_READ: Permission[] = [
  'org:read',
  'members:read',
  'farm:read',
  'parcel:read',
  'crop:read',
  'plant:read',
  'activity:read',
  'passport:read',
  'document:read',
];

export const ROLE_PERMISSIONS: Record<SystemRole, readonly Permission[]> = {
  owner: PERMISSIONS,
  farm_manager: [
    ...ALL_READ,
    'members:manage',
    'audit:read',
    'farm:write',
    'parcel:write',
    'crop:write',
    'plant:write',
    'activity:write',
    'passport:share',
    'document:write',
    'document:sensitive',
    'advice:write',
  ],
  farmer: [
    ...ALL_READ,
    'farm:write',
    'parcel:write',
    'crop:write',
    'plant:write',
    'activity:write',
    'document:write',
    'document:sensitive',
  ],
  agronomist: [...ALL_READ, 'activity:write', 'advice:write'],
  employee: [
    'org:read',
    'parcel:read',
    'crop:read',
    'plant:read',
    'plant:write',
    'activity:read',
    'activity:write',
  ],
  external_collaborator: ['org:read', 'parcel:read', 'passport:read'],
  read_only: ALL_READ,
};

export const ROLE_LABELS: Record<SystemRole, { el: string; en: string }> = {
  owner: { el: 'Ιδιοκτήτης οργανισμού', en: 'Organization Owner' },
  farm_manager: { el: 'Διαχειριστής εκμετάλλευσης', en: 'Farm Manager' },
  farmer: { el: 'Γεωργός', en: 'Farmer' },
  agronomist: { el: 'Γεωπόνος', en: 'Agronomist' },
  employee: { el: 'Εργαζόμενος', en: 'Employee' },
  external_collaborator: { el: 'Εξωτερικός συνεργάτης', en: 'External Collaborator' },
  read_only: { el: 'Μόνο ανάγνωση', en: 'Read-only User' },
};
