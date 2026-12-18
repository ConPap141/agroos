'use client';

import { useCallback } from 'react';
import { ApiError } from './api';
import { useI18n } from './i18n';

/** Turns an API error into a sentence in the user's language. Stable between renders. */
export function useErrorText() {
  const { t, tx } = useI18n();
  return useCallback(
    (e: unknown): string => {
      if (!(e instanceof ApiError)) return t('common.error');
      if (e.code === 'invalid_geometry') return t('err.invalid_geometry', { reason: String(e.body.reason ?? '') });
      if (e.code === 'validation_failed' && Array.isArray(e.body.issues) && e.body.issues[0]) {
        return `${t('err.validation_failed')} (${e.body.issues[0].message})`;
      }
      return tx(`err.${e.code}`, 'common.error');
    },
    [t, tx],
  );
}
