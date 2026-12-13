export function secondsTone(seconds = 1): Int16Array {
    const out = new Int16Array(24000 * seconds);
    for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 8000);
    return out;
}

export const oneSecondTone = (): Int16Array => secondsTone();
