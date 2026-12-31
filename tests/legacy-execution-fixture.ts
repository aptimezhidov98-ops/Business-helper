import {validateBackup,type FullBackupV3,type FullBackupV4,type FullBackupV5,type FullBackupV6,type FullBackupV7} from '../apps/web/src/local-backup.ts';
import type {RecordEnvelope,Receipt} from '../apps/web/src/order-store.ts';
import {storedOrderFingerprint} from '../apps/web/src/order-stock.ts';
import {stockCommandFingerprintV4} from '../packages/domain/src/stock.ts';
/** Only to seed tests that explicitly simulate a pre-execution-date writer.
 * Current business export never strips dates or invokes this helper. */
export function legacyExecutionFixture(value:FullBackupV7,version:3):FullBackupV3;
export function legacyExecutionFixture(value:FullBackupV7,version:4):FullBackupV4;
export function legacyExecutionFixture(value:FullBackupV7,version:5):FullBackupV5;
export function legacyExecutionFixture(value:FullBackupV7,version:6):FullBackupV6;
export function legacyExecutionFixture(value:FullBackupV7,version:3|4|5|6):FullBackupV3|FullBackupV4|FullBackupV5|FullBackupV6{
 const orders=(value.orders as RecordEnvelope[]).map(r=>({...r,events:r.events.map(({executionDay:_,...e})=>e)})),events=new Map(orders.flatMap(r=>r.events.map(e=>[e.opId,e] as const))),orderOperations=(value.orderOperations as Receipt[]).map(r=>r.kind==='command'?{...r,fingerprint:storedOrderFingerprint(events.get(r.opId)!)}:r),stockLedgers=value.stockLedgers.map(l=>({...l,events:l.events.map(({executionDay:_,...e})=>({...e,fingerprint:stockCommandFingerprintV4(l.scope,{...l.scope,opId:e.opId,expectedRevision:e.revision-1,action:e.action,...(e.lot?{lot:e.lot}:{}),...(e.cost?{cost:e.cost}:{})})}))}));
 const {costingVersions,...base}=value,legacy=validateBackup({...base,formatVersion:version,orders,orderOperations,stockLedgers,...(version>=4?{costingVersions}:{})});if(legacy.formatVersion!==version)throw Error('legacy fixture format');return legacy;
}
