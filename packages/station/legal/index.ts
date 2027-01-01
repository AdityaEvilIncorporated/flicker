export {
  cleanNumber,
  gstinCheckDigit,
  isFssai,
  isGstin,
  looksLikeGstin,
  type LegalDetails,
} from './check';
export {
  changedFields,
  legalBody,
  logLegal,
  newestLegal,
  newestLegalRow,
  readLegalDetails,
  saveLegal,
} from './details';
export { mountLegal, type LegalOptions } from './routes';
