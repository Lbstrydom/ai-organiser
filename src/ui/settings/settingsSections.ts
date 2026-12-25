/** Every settings section: its title, its icon and what draws it. On which page it stands is said by `core/settingsPlaces.ts`. */
import type { Translations } from '../../i18n/types';
import type AIOrganiserPlugin from '../../main';
import { AgentConnectorsSettingsSection } from './AgentConnectorsSettingsSection';
import { AgentIndexSettingsSection } from './AgentIndexSettingsSection';
import { AIChatSettingsSection } from './AIChatSettingsSection';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { AiWorkspacesSettingsSection } from './AiWorkspacesSettingsSection';
import { AudioNarrationSettingsSection } from './AudioNarrationSettingsSection';
import { AudioTranscriptionSettingsSection } from './AudioTranscriptionSettingsSection';
import type { BaseSettingSection } from './BaseSettingSection';
import { BasesSettingsSection } from './BasesSettingsSection';
import { BrandSettingsSection } from './BrandSettingsSection';
import { CanvasSettingsSection } from './CanvasSettingsSection';
import { CaptureInboxSettingsSection } from './CaptureInboxSettingsSection';
import { ClaudeImportSettingsSection } from './ClaudeImportSettingsSection';
import { CloudInventorySettingsSection } from './CloudInventorySettingsSection';
import { ConfigurationSettingsSection } from './ConfigurationSettingsSection';
import { DigitisationSettingsSection } from './DigitisationSettingsSection';
import { ExportSettingsSection } from './ExportSettingsSection';
import { FindEmbedsSettingsSection } from './FindEmbedsSettingsSection';
import { GoogleTasksSettingsSection } from './GoogleTasksSettingsSection';
import { InboxSweepSettingsSection } from './InboxSweepSettingsSection';
import { InterfaceSettingsSection } from './InterfaceSettingsSection';
import { KindleSettingsSection } from './KindleSettingsSection';
import { LLMSettingsSection } from './LLMSettingsSection';
import { MermaidChatSettingsSection } from './MermaidChatSettingsSection';
import { MinutesSettingsSection } from './MinutesSettingsSection';
import { MobileSettingsSection } from './MobileSettingsSection';
import { NewsletterSettingsSection } from './NewsletterSettingsSection';
import { NotebookLMSettingsSection } from './NotebookLMSettingsSection';
import { PlaudImportSettingsSection } from './PlaudImportSettingsSection';
import { PrivacySettingsSection } from './PrivacySettingsSection';
import { ProjectsSettingsSection } from './ProjectsSettingsSection';
import { ProtectedFoldersSettingsSection } from './ProtectedFoldersSettingsSection';
import { QuickCommandsSettingsSection } from './QuickCommandsSettingsSection';
import { ResearchSettingsSection } from './ResearchSettingsSection';
import { SemanticSearchSettingsSection } from './SemanticSearchSettingsSection';
import { SketchSettingsSection } from './SketchSettingsSection';
import { SlidesSettingsSection } from './SlidesSettingsSection';
import { SpecialistProvidersSettingsSection } from './SpecialistProvidersSettingsSection';
import { SummarizationSettingsSection } from './SummarizationSettingsSection';
import { TaggingSettingsSection } from './TaggingSettingsSection';
import { VaultUpkeepSettingsSection } from './VaultUpkeepSettingsSection';
import { VisualSearchSettingsSection } from './VisualSearchSettingsSection';
import { YourAiSection } from './YourAiSection';

export interface SectionDef {
    readonly title: (t: Translations) => string;
    readonly Section: new (plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) => BaseSettingSection;
}

const def = (title: SectionDef['title'], Section: SectionDef['Section']): SectionDef => ({ title, Section });

export const SETTINGS_SECTIONS: Readonly<Record<string, SectionDef>> = {
    'your-ai': def((t) => t.yourAi.title, YourAiSection),
    'ai-provider': def((t) => t.settings.llm.title, LLMSettingsSection),
    'specialist-providers': def((t) => t.settings.specialistProviders.title, SpecialistProvidersSettingsSection),
    'tagging': def((t) => t.features.tagging.label, TaggingSettingsSection),
    'summarization': def((t) => t.features.summarize.label, SummarizationSettingsSection),
    'sub-audio': def((t) => t.settings.audioTranscription.title, AudioTranscriptionSettingsSection),
    'sub-audio-narration': def((t) => t.features['audio-narration'].label, AudioNarrationSettingsSection),
    'sub-digitisation': def((t) => t.features.digitisation.label, DigitisationSettingsSection),
    'sub-sketch': def((t) => t.features.sketch.label, SketchSettingsSection),
    'sub-kindle': def((t) => t.features.kindle.label, KindleSettingsSection),
    'meeting-minutes': def((t) => t.features.minutes.label, MinutesSettingsSection),
    'sub-semantic-search': def((t) => t.features['semantic-search'].label, SemanticSearchSettingsSection),
    'sub-visual-search': def((t) => t.features['visual-search'].label, VisualSearchSettingsSection),
    'sub-canvas': def((t) => t.features.canvas.label, CanvasSettingsSection),
    'sub-mermaid': def((t) => t.features['mermaid-chat'].label, MermaidChatSettingsSection),
    'sub-agent-index': def((t) => t.features['agent-index'].label, AgentIndexSettingsSection),
    'sub-agent-connectors': def((t) => t.features['agent-connectors'].label, AgentConnectorsSettingsSection),
    'sub-research': def((t) => t.features.research.label, ResearchSettingsSection),
    'ai-chat': def((t) => t.settings.aichat.chatRootFolderTitle, AIChatSettingsSection),
    'sub-pres-models': def((t) => t.features.presentation.label, SlidesSettingsSection),
    'sub-bases': def((t) => t.features.bases.label, BasesSettingsSection),
    'sub-notebooklm': def((t) => t.features.notebooklm.label, NotebookLMSettingsSection),
    'sub-newsletter': def((t) => t.features.newsletter.label, NewsletterSettingsSection),
    'sub-cloud-inventory': def((t) => t.features['cloud-inventory'].label, CloudInventorySettingsSection),
    'sub-inbox-sweep': def((t) => t.features['inbox-sweep'].label, InboxSweepSettingsSection),
    'sub-capture-inbox': def((t) => t.features['capture-inbox'].label, CaptureInboxSettingsSection),
    'sub-google-tasks': def((t) => t.features['google-tasks-export'].label, GoogleTasksSettingsSection),
    'sub-projects': def((t) => t.projects.sectionTitle, ProjectsSettingsSection),
    'sub-ai-workspaces': def((t) => t.features['ai-workspaces'].label, AiWorkspacesSettingsSection),
    'sub-claude-import': def((t) => t.features['claude-import'].label, ClaudeImportSettingsSection),
    'sub-plaud-import': def((t) => t.features['plaud-import'].label, PlaudImportSettingsSection),
    'sub-vault-upkeep': def((t) => t.features['vault-upkeep'].label, VaultUpkeepSettingsSection),
    'sub-find-embeds': def((t) => t.features['embed-scan'].label, FindEmbedsSettingsSection),
    'sub-export': def((t) => t.features.export.label, ExportSettingsSection),
    'sub-brand': def((t) => t.settings.brand.title, BrandSettingsSection),
    'sub-quick-commands': def((t) => t.settings.interface.pinnedTitle, QuickCommandsSettingsSection),
    'sub-interface': def((t) => t.settings.interface.title, InterfaceSettingsSection),
    'sub-protected-folders': def((t) => t.protectedFolders.sectionTitle, ProtectedFoldersSettingsSection),
    'sub-privacy': def((t) => t.settingsPages.privacy.changesTitle, PrivacySettingsSection),
    'sub-mobile': def((t) => t.settings.mobile.title, MobileSettingsSection),
    'advanced': def((t) => t.settings.configuration.title, ConfigurationSettingsSection),
};
