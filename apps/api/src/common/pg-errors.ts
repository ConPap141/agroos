import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

/** Turns expected PostgreSQL errors into clear API errors. Anything else is re-thrown. */
export function mapPgError(err: unknown, conflictCode = 'duplicate'): never {
  const e = err as { code?: string; message?: string; constraint?: string };
  if (e?.code === '22023' && e.message?.startsWith('invalid_geometry:')) {
    throw new UnprocessableEntityException({
      message: 'The boundary is not a valid polygon',
      code: 'invalid_geometry',
      reason: e.message.replace('invalid_geometry:', '').trim(),
    });
  }
  if (e?.code === '23505') {
    throw new ConflictException({ message: 'Already exists', code: conflictCode, constraint: e.constraint });
  }
  if (e?.code === '42501') {
    // A reference to another organization's record. Answer as if it does not exist (404, not 403),
    // so the response does not confirm that the id is real somewhere else.
    throw new NotFoundException({ message: 'Referenced record not found', code: 'reference_not_found' });
  }
  throw err;
}
