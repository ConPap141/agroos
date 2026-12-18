# Offline sync contract (mobile app)

The phone keeps its own copy of the data and a queue of changes made offline. Two routes carry everything.

## Sending changes: `POST /organizations/:orgId/sync/push`
Body: `{ "deviceId": "...", "ops": [ ... up to 100 ... ] }`. Operations are applied in order; one failing does not stop the others.

| type | what | key fields |
|---|---|---|
| `activity.create` | record work | `opId` (= id of the new record), `parcelId`, `data` |
| `activity.correct` | new version of an activity | `opId` (= id of the new version), `targetId` (version the person saw), `data` incl. `reason` |
| `activity.void` | cancel an entry | `opId`, `targetId`, `reason` |
| `plant.create` | register a tree | `opId` (= id of the new tree), `parcelId`, `data` |
| `plant.update` | edit a tree | `opId`, `targetId`, `baseUpdatedAt` (the tree's `updatedAt` as the phone saw it), `data` |

Each operation gets one answer: `applied`, `duplicate` (already done, nothing repeated), `conflict`
(someone changed it first: nothing was overwritten and `serverRecord` is the server's current version),
or `rejected` (with `code` and `message`). The phone creates ids itself (UUID), so retrying after a
dropped connection can never create a second record. Ids that belong to another organization are
rejected as `id_unavailable` without revealing anything.

What the phone should do with a **conflict**: show both versions and let the person choose, then send
a new operation (for a tree, with the new `baseUpdatedAt`; for an activity, a correction of the
server's current version). It must never discard the person's entry silently.

## Receiving changes: `GET /organizations/:orgId/sync/pull/:entity?cursor=&limit=`
`entity` is `parcels` (with boundary `geometry`), `plants`, `activities` (every version, with its
status, so corrections and voids arrive too), `products` or `crop-seasons`. Records come oldest change first.
Keep `nextCursor` from each page and send it next time; `hasMore: true` means ask again at once.
An empty page leaves the cursor as it was. Changes from the last couple of seconds are held back
(`SYNC_SAFETY_LAG_MS`, default 2000) so a slow transaction can never be skipped.

Removed or archived records arrive as changes of their `status`; nothing is ever deleted.

## Photos: `POST /organizations/:orgId/activities/:activityId/attachments`
Photos are not part of push (they are files), but follow the same rules:
- The phone sends an `id` form field it chose itself. The same `id` again returns the stored photo
  and adds nothing; an `id` that belongs to another organization is answered `409 id_unavailable`.
- A photo is only sent after the activity it belongs to has been delivered (the activity's `opId` is
  the id to use). A connection problem keeps the photo and retries next round; a refusal
  (activity voided, file too large or not a photo) marks only that photo as failed and the person
  decides (nothing is deleted silently).
- The phone shrinks photos (longest side 1600 px, JPEG) and keeps them in the app's own storage until sent.

## Planned work (tasks)
Entity `tasks` (pull) and operations `task.create`, `task.complete`, `task.cancel`:
- `task.create`: `opId` is the task's id (repeat sends answer "duplicate").
- `task.complete` (`data.completedOn`, optional `data.activityId`): closes the task. A repeating task also gets
  its next occurrence on the server, counted from the day the work was really done (not from the old due date),
  so a job done three weeks late does not leave an already-overdue copy. The next occurrence reaches the phone
  with the next pull. If the linked activity did not arrive, the task is still completed, without the link.
- Closing a task twice the same way is "duplicate"; closing it the other way (done vs cancelled) is a
  "conflict" with the server's record, never overwritten.
- Reminders are scheduled **on the phone** from its own copy of the tasks (08:00 local time, N days before the
  due date), so they work with no signal. No email or push is sent by the server yet.
- Tasks use the `activity:read` / `activity:write` permissions.

## Stock (inventory)

`stock` is a read-only pull entity: one record per tracked product with its balance in the product's own unit
(`balance`, `unit`, `lowStockThreshold`, `low`, `negative`). It comes from the append-only ledger `stock_movements`.
The phone never writes stock directly. Recording, correcting or voiding an activity changes the ledger on the
server (inside the same transaction), so a retried push cannot deduct twice (unique index on activity, product, kind).
Balances may go negative; work is never blocked. Receipts and counts are entered on the website.

## Not part of sync yet
Documents, agronomist advice, health checks, tree groups, and parcel and boundary editing. Documents and advice
are used on the website for now.
