/** Use your own PowerPoint template: the pure pipeline (read, match, plan, theme, write). */
export * from './templateTypes';
export { scanTemplate, templateZipCode, type ScanPorts } from './templateScanner';
export { deriveBindings, bindLayoutAs, compatibleLayouts, type Derivation, type ReviewNote, type ReviewReason } from './templateDeriver';
export { planTemplateSlides, type OutputSlide, type OutputSlots, type TemplateRenderTarget, type TextPara, type RectIn } from './templateLayoutResolver';
export { templateTheme, profileTheme } from './templateTheme';
export { writeTemplatePackage, type WriteInput, type WriterPorts, type WriterSlide } from './templatePackageWriter';
