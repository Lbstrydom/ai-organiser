import type { FeatureId } from '../../core/features';
import type AIOrganiserPlugin from '../../main';
import { dependentsOf, resolveDisable, resolveEnable } from '../../services/featureService';
import { FeatureConfirmModal } from '../modals/FeatureConfirmModal';

/**
 * A feature goes on or off. When others must go on with it, or would stop with it, the person is asked first; nothing is written before the answer.
 * `back` puts the switch as it was. The flags are worked out from the settings as they are at the moment of the answer.
 */
export function switchFeature(plugin: AIOrganiserPlugin, id: FeatureId, on: boolean, hostDocument: Document, back: () => void): void {
    const { t, settings } = plugin;
    const names = (ids: readonly FeatureId[]): string => ids.map((other) => t.features[other].label).join(', ');
    const write = (): void => {
        const { flags } = on ? resolveEnable(settings.featureFlags, id) : resolveDisable(settings, id);
        void plugin.applyFeatureFlags(flags);
    };
    const others = on ? resolveEnable(settings.featureFlags, id).also : dependentsOf(settings, id);
    if (others.length === 0) { write(); return; }
    const text = on ? t.settingsPages.together : t.settingsPages.stopsToo;
    new FeatureConfirmModal(plugin.app, {
        title: text.title,
        body: text.body.replace('{feature}', names([id])).replace('{others}', names(others)),
        confirmText: others.length === 1 ? text.both : text.all,
        cancelText: t.features.cancel,
        warning: !on,
        onConfirm: write,
        onCancel: back,
        hostDocument,
    }).open();
}
