/**
 * csvUtils.js — Safe CSV cell encoding preventing spreadsheet formula injection
 * while preserving numeric values (including negative indices like -0.1234).
 */

export function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  let str = String(value);

  // Neutralize spreadsheet formula triggers unless it's a valid finite negative number
  const isNegativeNumber = /^-\d+(\.\d+)?$/.test(str.trim());
  if (!isNegativeNumber && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }

  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
