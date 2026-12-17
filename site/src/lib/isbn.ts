function check13(body: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - sum % 10) % 10;
}

export function cleanIsbn(input: string | null | undefined): string | null {
  if (!input) return null;
  const value = input
    .replace(/^[\p{White_Space}\u001c-\u001f]+/u, "")
    .replace(/^=/, "")
    .replace(/[\p{White_Space}\u001c-\u001f'"\-]/gu, "")
    .toUpperCase();

  if (/^97[89][0-9]{10}$/u.test(value)) {
    return check13(value) === Number(value[12]) ? value : null;
  }
  if (!/^[0-9]{6,9}[0-9X]$/u.test(value)) return null;
  const ten = value.padStart(10, "0");
  let sum = ten[9] === "X" ? 10 : Number(ten[9]);
  for (let i = 0; i < 9; i++) sum += (10 - i) * Number(ten[i]);
  if (sum % 11 !== 0) return null;
  const body = "978" + ten.slice(0, 9);
  return body + check13(body);
}
