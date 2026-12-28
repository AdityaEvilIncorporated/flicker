/** A restaurant's own Excel or CSV file as checked menu rows. Saving and screens live elsewhere. */
export * from './compare.ts';
export * from './menu-rows.ts';
export { readCells, readMenuFile } from './read-file.ts';
export { MAX_FILE_BYTES, MAX_ROWS, MenuFileError, type TableRow } from './table.ts';
export { writeSheet } from './xlsx.ts';
