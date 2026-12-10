'use strict';
// Shared by the proforma documents (status_colors.py, kinds.py and the company
// details in pdf.py).

const STATUSES = ['draft', 'sent', 'accepted', 'expired', 'paid', 'void'];

// status -> [strong colour for the status cell, soft tint for a whole row]
const STATUS_COLORS = {
  draft: ['94A3B8', 'F1F5F9'],
  sent: ['3B82F6', 'DBEAFE'],
  accepted: ['14B8A6', 'CCFBF1'],
  paid: ['16A34A', 'DCFCE7'],
  converted: ['16A34A', 'DCFCE7'], // retired name for paid
  expired: ['F59E0B', 'FEF3C7'],
  void: ['EF4444', 'FEE2E2'],
};
const statusColors = (status) => STATUS_COLORS[status] || ['94A3B8', 'F1F5F9'];
const statusLabel = (status) => (status === 'converted' ? 'Paid' : status.charAt(0).toUpperCase() + status.slice(1));

const SERVICE_RE = /(\(hrs\)|\bhrs?\b|repair|overtime|labour|servic|relocation|refilling|restore operations|mechanical works|electrical works|machine check)/i;
const inferLineKind = (description) => (SERVICE_RE.test(description || '') ? 'SERVICE' : 'PART');

// The company's own payment details, as printed on the paper proforma.
const COMPANY_NAME = 'PRINTEX ENGINEERS LIMITED';
const COMPANY_ADDRESS_LINES = ['P.O BOX 5800-00200', 'NAIROBI-KENYA'];
const PAYMENT_DETAILS = [
  ['NAME', 'PRINTEX ENGINEERS LTD'], ['BANK', 'NCBA BANK KENYA PLC'], ['BRANCH', 'LUNGA LUNGA'],
  ['BRANCH CODE', '07128'], ['BANK CODE', '07000'], ['SWIFT CODE', 'CBAFKENX'],
  ['ACCOUNT NO', '3026970037'], ['PIN NO', 'P051550104M'],
];
const PAYBILL = [['PAYBILL NUMBER', '880100'], ['ACCOUNT NUMBER', '051501'], ['NAME', 'PRINTEX ENGINEERS LTD']];
const TILL = [['TILL NUMBER', '4977712'], ['ACCOUNT NAME', 'PRINTEX ENGINEERS LTD']];

// 1234567 cents -> "12,345.67"
const money = (n) => n.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',');
const kes = (cents) => money((cents || 0) / 100);

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// From "YYYY-MM-DD..." text.
const ddmmyyyy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const longDate = (iso) => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${iso.slice(8, 10)} ${MONTHS[d.getUTCMonth()]} ${iso.slice(0, 4)}`;
};
// Now, in the server's own time zone (Python's datetime.now()).
const pad2 = (n) => String(n).padStart(2, '0');
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const printedNow = () => { const d = new Date(); return `${ddmmyyyy(localToday())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

module.exports = {
  STATUSES, STATUS_COLORS, statusColors, statusLabel, inferLineKind, COMPANY_NAME, COMPANY_ADDRESS_LINES,
  PAYMENT_DETAILS, PAYBILL, TILL, money, kes, ddmmyyyy, longDate, localToday, printedNow,
};
