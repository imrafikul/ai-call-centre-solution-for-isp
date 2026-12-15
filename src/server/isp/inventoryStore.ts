import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { InventoryItem, TicketMaterialUsage } from '../../shared/types.ts';
import { getTenantDir } from '../config/store.ts';

function getInventoryPath(uid: string): string {
  return path.join(getTenantDir(uid), 'inventory.json');
}

function getDefaultInventoryItems(): InventoryItem[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: 'inv_drop_fiber',
      name: 'Drop Fiber Cable (1-Core)',
      unit: 'm',
      quantity: 1000,
      minAlert: 150,
      updatedAt: nowIso,
    },
    {
      id: 'inv_onu_gpon',
      name: 'GPON / EPON ONU Unit',
      unit: 'pcs',
      quantity: 25,
      minAlert: 5,
      updatedAt: nowIso,
    },
    {
      id: 'inv_patch_cord',
      name: 'SC/APC Patch Cord',
      unit: 'pcs',
      quantity: 40,
      minAlert: 8,
      updatedAt: nowIso,
    },
    {
      id: 'inv_fast_connector',
      name: 'Fiber Fast Connector',
      unit: 'pcs',
      quantity: 60,
      minAlert: 10,
      updatedAt: nowIso,
    },
    {
      id: 'inv_splitter',
      name: 'Optical Splitter (1:8 / 1:16)',
      unit: 'pcs',
      quantity: 12,
      minAlert: 3,
      updatedAt: nowIso,
    },
  ];
}

export function loadInventory(uid: string): InventoryItem[] {
  const filePath = getInventoryPath(uid);
  if (!fs.existsSync(filePath)) {
    const defaults = getDefaultInventoryItems();
    saveInventory(uid, defaults);
    return defaults;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as InventoryItem[]) : getDefaultInventoryItems();
  } catch {
    return getDefaultInventoryItems();
  }
}

export function saveInventory(uid: string, items: InventoryItem[]): InventoryItem[] {
  const filePath = getInventoryPath(uid);
  const trimmed = items.slice(0, 100);
  fs.writeFileSync(filePath, JSON.stringify(trimmed, null, 2), { mode: 0o600 });
  return trimmed;
}

export function upsertInventoryItem(
  uid: string,
  input: {
    id?: string;
    name: string;
    unit: string;
    quantity: number;
    minAlert?: number;
  }
): InventoryItem[] {
  const items = loadInventory(uid);
  const name = String(input.name || '').trim().slice(0, 80);
  const unit = String(input.unit || 'pcs').trim().slice(0, 16) || 'pcs';
  const quantity = Math.max(0, Math.round(Number(input.quantity) || 0));
  const minAlert = Math.max(0, Math.round(Number(input.minAlert ?? 5) || 0));
  if (!name) throw new Error('Stock item name is required.');

  const nowIso = new Date().toISOString();
  const id = input.id?.trim() || `inv_${crypto.randomBytes(4).toString('hex')}`;
  const idx = items.findIndex((i) => i.id === id);
  const nextItem: InventoryItem = {
    id,
    name,
    unit,
    quantity,
    minAlert,
    updatedAt: nowIso,
  };
  if (idx >= 0) {
    items[idx] = nextItem;
  } else {
    items.push(nextItem);
  }
  return saveInventory(uid, items);
}

export function adjustInventoryStock(
  uid: string,
  itemId: string,
  delta: number
): InventoryItem[] {
  const items = loadInventory(uid);
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx === -1) throw new Error('Inventory item not found.');
  items[idx] = {
    ...items[idx],
    quantity: Math.max(0, Math.round(items[idx].quantity + delta)),
    updatedAt: new Date().toISOString(),
  };
  return saveInventory(uid, items);
}

export function deleteInventoryItem(uid: string, itemId: string): InventoryItem[] {
  const items = loadInventory(uid).filter((i) => i.id !== itemId);
  return saveInventory(uid, items);
}

export function deductMaterialsFromInventory(
  uid: string,
  usages: Array<{ itemId: string; quantity: number }>
): { inventory: InventoryItem[]; recorded: TicketMaterialUsage[] } {
  const items = loadInventory(uid);
  const recorded: TicketMaterialUsage[] = [];
  const nowIso = new Date().toISOString();

  for (const u of usages) {
    const qty = Math.max(0, Math.round(Number(u.quantity) || 0));
    if (!u.itemId || qty <= 0) continue;
    const idx = items.findIndex((i) => i.id === u.itemId);
    if (idx === -1) continue;
    items[idx] = {
      ...items[idx],
      quantity: Math.max(0, items[idx].quantity - qty),
      updatedAt: nowIso,
    };
    recorded.push({
      itemId: items[idx].id,
      name: items[idx].name,
      unit: items[idx].unit,
      quantity: qty,
    });
  }

  return {
    inventory: saveInventory(uid, items),
    recorded,
  };
}
