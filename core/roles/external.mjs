// External parties as nodes: technician, building management, owner.
// Their skills send a request and WAIT. A later signal from that party (technician note, email, phone note)
// completes the waiting task; if nobody answers before the due time, the deadline watcher escalates to a human.
import { wait } from './common.mjs';

export const technician = { id: 'technician', skills: { technician_visit: (t) => wait('technician', `Waiting for ${t.data?.technician || 'technician'} to confirm a time and report back`) } };
export const buildingMgmt = { id: 'building_mgmt', skills: { building_mgmt_request: (t) => wait('building_mgmt', `Waiting for building management (${t.data?.contact || ''}) to reply`) } };
export const owner = { id: 'owner', skills: { owner_request: (t) => wait('owner', `Waiting for the owner's written reply (${t.data?.owner || ''})`) } };
