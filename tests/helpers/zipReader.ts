import { crc32 } from '../../src/utils/zipStore';

// A tiny independent ZIP reader (central directory), so the writer is not checked against itself.
export function readZip(zip: Uint8Array): Array<{ name: string; data: Uint8Array; crcOk: boolean }> {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	let end = -1;
	for (let i = zip.length - 22; i >= 0; i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
	if (end < 0) throw new Error('no end record');
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const out: Array<{ name: string; data: Uint8Array; crcOk: boolean }> = [];
	for (let n = 0; n < count; n++) {
		if (view.getUint32(at, true) !== 0x02014b50) throw new Error('bad central header');
		const method = view.getUint16(at + 10, true);
		const crc = view.getUint32(at + 16, true);
		const size = view.getUint32(at + 24, true);
		const nameLen = view.getUint16(at + 28, true);
		const extraLen = view.getUint16(at + 30, true);
		const commentLen = view.getUint16(at + 32, true);
		const local = view.getUint32(at + 42, true);
		const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
		if (method !== 0) throw new Error('expected stored');
		if (view.getUint32(local, true) !== 0x04034b50) throw new Error('bad local header');
		const lname = view.getUint16(local + 26, true);
		const lextra = view.getUint16(local + 28, true);
		const data = zip.subarray(local + 30 + lname + lextra, local + 30 + lname + lextra + size);
		out.push({ name, data, crcOk: crc32(data) === crc });
		at += 46 + nameLen + extraLen + commentLen;
	}
	return out;
}
