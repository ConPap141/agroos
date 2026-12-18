'use client';

import { useRef, useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { Attachment, fileUrl, uploadFile, api } from '@/lib/api';
import { shrinkImage } from '@/lib/activities';
import { useErrorText } from '@/lib/errors';
import { useI18n } from '@/lib/i18n';
import { AuthImage } from './AuthImage';

const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,application/pdf';

/** Shrinks photos and uploads files one by one; returns the names that failed. */
export async function uploadAll(orgId: string, activityId: string, files: File[], errorText: (e: unknown) => string) {
  const failed: { name: string; error: string }[] = [];
  for (const f of files) {
    try {
      const blob = await shrinkImage(f);
      const name = blob === f ? f.name : f.name.replace(/\.[^.]+$/, '') + '.jpg';
      await uploadFile(`/organizations/${orgId}/activities/${activityId}/attachments`, blob, name);
    } catch (e) {
      failed.push({ name: f.name, error: errorText(e) });
    }
  }
  return failed;
}

/** Photos and documents of an activity: view, add, remove. */
export function Attachments({
  orgId,
  activityId,
  items,
  canWrite,
  onChange,
}: {
  orgId: string;
  activityId: string;
  items: Attachment[];
  canWrite: boolean;
  onChange(): void;
}) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const base = `/organizations/${orgId}/attachments`;

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    const failed = await uploadAll(orgId, activityId, [...files], errorText);
    setErrors(failed.map((f) => t('activity.uploadFailed', f)));
    setBusy(false);
    if (input.current) input.current.value = '';
    onChange();
  }

  async function remove(id: string) {
    await api(`${base}/${id}/remove`, { method: 'POST' });
    setConfirm(null);
    onChange();
  }

  async function openDoc(a: Attachment) {
    const url = await fileUrl(`${base}/${a.id}/content`);
    const link = document.createElement('a');
    link.href = url;
    link.download = a.fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  const photos = items.filter((a) => a.kind === 'photo');
  const docs = items.filter((a) => a.kind === 'document');

  return (
    <div className="space-y-4">
      {errors.map((e) => (
        <Alert key={e}>{e}</Alert>
      ))}
      {photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {photos.map((a) => (
            <li key={a.id} className="space-y-1">
              <button type="button" onClick={() => setOpen(a.id)} className="block w-full overflow-hidden rounded-lg border border-stone-200">
                <AuthImage path={`${base}/${a.id}/content`} alt={a.caption ?? a.fileName} className="aspect-[4/3] w-full object-cover" />
              </button>
              {a.caption && <p className="text-xs text-stone-600">{a.caption}</p>}
              {canWrite &&
                (confirm === a.id ? (
                  <button type="button" onClick={() => remove(a.id)} className="text-xs font-medium text-red-700">
                    {t('activity.removePhotoConfirm')}
                  </button>
                ) : (
                  <button type="button" onClick={() => setConfirm(a.id)} className="text-xs text-stone-500 hover:text-red-700">
                    {t('activity.removePhoto')}
                  </button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {docs.length > 0 && (
        <ul className="space-y-1.5 text-sm">
          {docs.map((a) => (
            <li key={a.id} className="flex items-center gap-3">
              <button type="button" onClick={() => openDoc(a)} className="font-medium text-brand-800 hover:underline">
                📄 {a.fileName}
              </button>
              <span className="text-xs text-stone-500">{Math.max(1, Math.round(a.sizeBytes / 1024))} KB</span>
              {canWrite && (
                <button type="button" onClick={() => (confirm === a.id ? remove(a.id) : setConfirm(a.id))} className="text-xs text-stone-500 hover:text-red-700">
                  {confirm === a.id ? t('activity.removePhotoConfirm') : t('activity.removePhoto')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <div>
          <input ref={input} type="file" accept={ACCEPT} multiple className="sr-only" id={`up-${activityId}`} onChange={(e) => add(e.target.files)} />
          <Button type="button" variant="secondary" loading={busy} onClick={() => input.current?.click()}>
            {busy ? t('activity.uploading') : t('activity.addPhotos')}
          </Button>
          <p className="mt-1 text-xs text-stone-500">{t('activity.photosHelp')}</p>
        </div>
      )}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/80 p-4" role="dialog" aria-modal onClick={() => setOpen(null)}>
          <AuthImage path={`${base}/${open}/content`} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      )}
    </div>
  );
}
