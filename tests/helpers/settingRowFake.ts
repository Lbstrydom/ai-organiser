/** A `Setting` that only remembers what a row says and what its button does. */
export interface Row { name: string; desc: string; button?: { text: string; disabled: boolean; press: () => Promise<void> } }
export const settingRows: Row[] = [];

export class FakeSetting {
    row: Row = { name: '', desc: '' };
    constructor() { settingRows.push(this.row); }
    setName(v: string) { this.row.name = v; return this; }
    setDesc(v: string) { this.row.desc = v; return this; }
    addButton(cb: (b: unknown) => void) {
        const state = { text: '', disabled: false, press: async () => undefined as void };
        const button = {
            setButtonText: (v: string) => { state.text = v; return button; },
            setDisabled: (v: boolean) => { state.disabled = v; return button; },
            onClick: (f: () => Promise<void>) => { state.press = f; return button; },
        };
        this.row.button = state;
        cb(button);
        return this;
    }
}
