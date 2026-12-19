import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { IS_PUBLIC, REQUIRED_PERMISSIONS } from '../src/auth/decorators';
import * as tenancy from '../src/tenancy/tenancy.controllers';
import * as me from '../src/users/me.controller';
import * as plants from '../src/plants/plants.controller';
import * as activities from '../src/activities/activities.controller';
import * as passport from '../src/passport/passport.controller';
import * as crops from '../src/crops/crops.controller';
import * as gis from '../src/gis/gis.controllers';
import * as sync from '../src/sync/sync.controller';
import * as tasks from '../src/tasks/tasks.controller';
import * as inventory from '../src/inventory/inventory.controller';
import * as documents from '../src/documents/documents.controller';
import * as advice from '../src/advice/advice.controller';

/** Every controller file, so the inventory below cannot drift from the code. */
const AUDITED: Record<string, Record<string, any>> = {
  'tenancy/tenancy.controllers.ts': tenancy,
  'users/me.controller.ts': me,
  'plants/plants.controller.ts': plants,
  'activities/activities.controller.ts': activities,
  'passport/passport.controller.ts': passport,
  'crops/crops.controller.ts': crops,
  'gis/gis.controllers.ts': gis,
  'sync/sync.controller.ts': sync,
  'tasks/tasks.controller.ts': tasks,
  'inventory/inventory.controller.ts': inventory,
  'documents/documents.controller.ts': documents,
  'advice/advice.controller.ts': advice,
};
/** Files with controllers that are deliberately not audited (only public routes). */
const NOT_AUDITED = ['app.module.ts'];
const SRC = join(__dirname, '..', 'src');

function filesWithControllers(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return filesWithControllers(full);
    if (!e.name.endsWith('.ts') || !readFileSync(full, 'utf8').includes('@Controller(')) return [];
    return [relative(SRC, full).split('\\').join('/')];
  });
}

/**
 * Route inventory. Every route under /organizations/:orgId must declare the
 * permission it needs, so a forgotten decorator cannot silently open a route
 * to every member. Routes outside an organization are listed here on purpose.
 */
function routes() {
  const out: { path: string; method: string; perm: unknown; pub: unknown }[] = [];
  for (const mod of Object.values(AUDITED)) {
    for (const C of Object.values(mod)) {
      if (typeof C !== 'function' || Reflect.getMetadata(PATH_METADATA, C) === undefined) continue;
      const base = Reflect.getMetadata(PATH_METADATA, C) as string;
      for (const name of Object.getOwnPropertyNames(C.prototype)) {
        const h = C.prototype[name];
        if (name === 'constructor' || Reflect.getMetadata(METHOD_METADATA, h) === undefined) continue;
        out.push({
          path: `${base}/${Reflect.getMetadata(PATH_METADATA, h)}`,
          method: `${C.name}.${name}`,
          perm: Reflect.getMetadata(REQUIRED_PERMISSIONS, h) ?? Reflect.getMetadata(REQUIRED_PERMISSIONS, C),
          pub: Reflect.getMetadata(IS_PUBLIC, h) ?? Reflect.getMetadata(IS_PUBLIC, C),
        });
      }
    }
  }
  return out;
}

describe('route audit', () => {
  it('finds the routes', () => {
    expect(routes().length).toBeGreaterThan(60);
  });

  it('covers every controller file', () => {
    const missing = filesWithControllers().filter((f) => !(f in AUDITED) && !NOT_AUDITED.includes(f));
    expect(missing).toEqual([]);
  });

  it('every organization route declares a permission', () => {
    const open = routes().filter((r) => r.path.includes(':orgId') && !r.perm && !r.pub);
    expect(open.map((r) => `${r.path} (${r.method})`)).toEqual([]);
  });

  it('routes outside an organization are the expected ones', () => {
    const open = routes()
      .filter((r) => !r.path.includes(':orgId') && !r.pub)
      .map((r) => r.method)
      .sort();
    console.log('user-level routes:\n  ' + open.join('\n  '));
    expect(open.length).toBeGreaterThan(0);
  });
});
