import { ConflictException, NotFoundException } from '@nestjs/common';
import { mapPgError } from '../src/common/pg-errors';

describe('mapPgError', () => {
  it('answers a cross-organization reference with 404, so it does not confirm the id exists elsewhere', () => {
    const err = Object.assign(new Error('cross-organization reference'), { code: '42501' });
    expect(() => mapPgError(err)).toThrow(NotFoundException);
    try {
      mapPgError(err);
    } catch (e) {
      expect((e as NotFoundException).getStatus()).toBe(404);
      expect((e as NotFoundException).getResponse()).toMatchObject({ code: 'reference_not_found' });
    }
  });

  it('keeps duplicates as 409 and re-throws anything unexpected', () => {
    expect(() => mapPgError({ code: '23505' })).toThrow(ConflictException);
    const other = new Error('boom');
    expect(() => mapPgError(other)).toThrow(other);
  });
});
