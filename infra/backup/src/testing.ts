/** For the test that restores a whole made-up restaurant (apps/api/test-cafe/restore.test.ts). */
export {
  generateX25519Identity as newKey,
  identityToRecipient as publicHalf,
} from 'age-encryption';
export { runBackup } from './backup';
export { saveDeleted } from './deleted';
export { differences, readFingerprint, type Fingerprint } from './fingerprint';
export { restoreBackup, tryUpdates } from './restore';
export { createBackupRole } from './role';
