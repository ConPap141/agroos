import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import type { Upload } from '../core/builders';

export interface TakenPhoto {
  uri: string;
  fileName: string;
}

/** Longest side of a stored photo. Field photos do not need more, and it keeps uploads small on weak networks. */
const MAX_SIDE = 1600;

/**
 * Takes a photo, shrinks it and keeps it in the app's own storage (not the cache, which the system may empty
 * while the phone is still offline). Returns null when cancelled; throws 'denied' without camera permission.
 */
export async function takePhoto(): Promise<TakenPhoto | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) throw new Error('denied');
  const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8, exif: false });
  if (shot.canceled || !shot.assets?.[0]) return null;
  const a = shot.assets[0];
  const resize = a.width >= a.height ? { width: Math.min(a.width, MAX_SIDE) } : { height: Math.min(a.height, MAX_SIDE) };
  const small = await manipulateAsync(a.uri, [{ resize }], { compress: 0.7, format: SaveFormat.JPEG });
  const dir = new Directory(Paths.document, 'photos');
  dir.create({ idempotent: true, intermediates: true });
  const fileName = `${Crypto.randomUUID()}.jpg`;
  const target = new File(dir, fileName);
  new File(small.uri).copy(target);
  return { uri: target.uri, fileName };
}

export function removePhotoFile(uri: string): void {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    /* already gone */
  }
}

/** How the sync engine reads and removes the phone's photo files. */
export const photoFiles = {
  part: (u: Upload) => ({ uri: u.fileUri, name: u.fileName, type: u.contentType }),
  remove: async (uri: string) => removePhotoFile(uri),
};
