import { ServerError } from '@flicker/dock-sdk/ui';
import { describe, expect, test } from 'vitest';
import { customerErrorMessage } from './api';
import {
  customerDetailsHash,
  customerDisplayName,
  formatConsentDate,
  formatOutletPlace,
  formatPhone,
  isRecordId,
  normalizePhone,
  parseCustomerRoute,
  validateCustomerFields,
} from './format';

describe('customer format helpers', () => {
  test('parses customer list and detail hashes cleanly', () => {
    expect(parseCustomerRoute('#/')).toBeNull();
    expect(parseCustomerRoute('#/customers')).toEqual({ kind: 'list' });
    expect(parseCustomerRoute('#/customers/')).toEqual({ kind: 'list' });
    const id = '11111111-2222-4333-8444-555555555555';
    expect(parseCustomerRoute(customerDetailsHash(id))).toEqual({ kind: 'details', id });
    expect(parseCustomerRoute(`#/customers/${id.toUpperCase()}`)).toEqual({ kind: 'details', id });
    expect(isRecordId(id)).toBe(true);
    expect(isRecordId('not-a-uuid')).toBe(false);
  });

  test('normalizes and formats phone numbers matching server rules', () => {
    expect(normalizePhone('90000 12345')).toBe('+919000012345');
    expect(normalizePhone('090000-12345')).toBe('+919000012345');
    expect(normalizePhone('+91 (90000) 12345')).toBe('+919000012345');
    expect(normalizePhone('+447700900123')).toBe('+447700900123');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('1000012345')).toBeNull();

    expect(formatPhone('+919000012345')).toBe('+91 90000 12345');
    expect(formatPhone('+447700900123')).toBe('+447700900123');
  });

  test('validates add and edit forms safely', () => {
    expect(validateCustomerFields({ name: '', phone: '' }).formError).toBeTruthy();
    expect(validateCustomerFields({ name: 'Asha Test', phone: '' })).toEqual({
      normalizedName: 'Asha Test',
    });
    expect(validateCustomerFields({ name: '', phone: '9000012345' })).toEqual({
      normalizedPhone: '+919000012345',
    });
    expect(
      validateCustomerFields({
        name: 'Asha Test',
        phone: '',
        keepExistingPhone: true,
        clearName: true,
      }),
    ).toEqual({});
    expect(
      validateCustomerFields({
        name: 'Asha Test',
        phone: '',
        keepExistingPhone: true,
        clearName: true,
        clearPhone: true,
      }).formError,
    ).toBeTruthy();
    expect(validateCustomerFields({ name: 'A'.repeat(121), phone: '' }).nameError).toBeTruthy();
    expect(validateCustomerFields({ name: '', phone: '999' }).phoneError).toBeTruthy();
  });

  test('formats names, dates, places, and safe error messages', () => {
    expect(customerDisplayName(null)).toBe('Unnamed customer');
    expect(customerDisplayName('  ')).toBe('Unnamed customer');
    expect(customerDisplayName('Rohan Test')).toBe('Rohan Test');
    expect(formatOutletPlace(null)).toBe('Place not recorded');
    expect(formatOutletPlace('3f2a1c9b-0000-4000-8000-000000000000')).toBe('Outlet 3F2A1C9B');
    expect(formatConsentDate('invalid')).toBe('Unknown time');
    expect(formatConsentDate('2026-12-28T10:30:00.000Z')).toContain('2026');

    expect(customerErrorMessage(new ServerError('CONFLICT', 409, 'raw'))).toContain(
      'already has this phone number',
    );
    expect(customerErrorMessage(new ServerError('OFFLINE', 0, 'raw'))).toContain(
      'No internet connection',
    );
    expect(customerErrorMessage(new ServerError('FORBIDDEN', 403, 'raw'))).toContain('not allowed');
  });
});
