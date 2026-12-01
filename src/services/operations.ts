import { getDB } from '../db/db';
import type { Operation, OperationStatus, OperationType } from '../db/types';
import { nowIso, uuid } from '../lib/ids';

/**
 * Operations journal. Long-running work (batch import, export, restore) writes a
 * 'pending' row before it starts and finishes it afterwards. Any row still
 * 'pending' at the next launch was interrupted (crash, OS kill, power loss).
 */
export async function startOperation(type: OperationType, projectId: string | null, detail = ''): Promise<Operation> {
  const op: Operation = {
    id: uuid(),
    type,
    status: 'pending',
    projectId,
    detail,
    startedAt: nowIso(),
    finishedAt: null,
    error: null,
  };
  await getDB().operations.add(op);
  return op;
}

export async function finishOperation(id: string, status: Exclude<OperationStatus, 'pending'>, error: string | null = null) {
  await getDB().operations.update(id, { status, error, finishedAt: nowIso() });
}

export async function listOperations(statuses?: OperationStatus[]): Promise<Operation[]> {
  const db = getDB();
  const rows = statuses ? await db.operations.where('status').anyOf(statuses).toArray() : await db.operations.toArray();
  return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Dismiss = mark acknowledged. Journal rows are tiny; we keep them for diagnostics. */
export async function acknowledgeOperation(id: string) {
  await getDB().operations.update(id, { status: 'done', finishedAt: nowIso() });
}
