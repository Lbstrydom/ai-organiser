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
    'tagging': def((t) => t.settings.tagging.title, TaggingSettingsSection),
    'summarization': def((t) => t.settings.summarization.title, SummarizationSettingsSection),
    'sub-audio': def((t) => t.settings.audioTranscription.title, AudioTranscriptionSettingsSection),
    'sub-audio-narration': def((t) => t.settings.audioNarration.title, AudioNarrationSettingsSection),
    'sub-digitisation': def((t) => t.settings.digitisation.title, DigitisationSettingsSection),
    'sub-sketch': def((t) => t.settings.sketch.title, SketchSettingsSection),
    'sub-kindle': def((t) => t.settings.kindle.title, KindleSettingsSection),
    'meeting-minutes': def((t) => t.settings.minutes.title, MinutesSettingsSection),
    'sub-semantic-search': def((t) => t.settings.semanticSearch.title, SemanticSearchSettingsSection),
    'sub-visual-search': def((t) => t.settings.visualSearch.title, VisualSearchSettingsSection),
    'sub-canvas': def((t) => t.canvas.settingsTitle, CanvasSettingsSection),
    'sub-mermaid': def((t) => t.modals.mermaidChat.settingsTitle, MermaidChatSettingsSection),
    'sub-agent-index': def((t) => t.agentIndex.sectionTitle, AgentIndexSettingsSection),
    'sub-agent-connectors': def((t) => t.agentConnectors.sectionTitle, AgentConnectorsSettingsSection),
    'sub-research': def((t) => t.settings.research.title, ResearchSettingsSection),
    'ai-chat': def((t) => t.settings.aichat.chatRootFolderTitle, AIChatSettingsSection),
    'sub-pres-models': def((t) => t.presentationModels.settingsTitle, SlidesSettingsSection),
    'sub-bases': def((t) => t.settings.bases.title, BasesSettingsSection),
    'sub-notebooklm': def((t) => t.settings.notebookLM.title, NotebookLMSettingsSection),
    'sub-newsletter': def((t) => t.settings.newsletter.title, NewsletterSettingsSection),
    'sub-cloud-inventory': def((t) => t.cloudInventory.sectionTitle, CloudInventorySettingsSection),
    'sub-inbox-sweep': def((t) => t.inboxSweep.sectionTitle, InboxSweepSettingsSection),
    'sub-capture-inbox': def((t) => t.captureInbox.sectionTitle, CaptureInboxSettingsSection),
    'sub-google-tasks': def((t) => t.googleTasks.sectionTitle, GoogleTasksSettingsSection),
    'sub-projects': def((t) => t.projects.sectionTitle, ProjectsSettingsSection),
    'sub-ai-workspaces': def((t) => t.aiWorkspaces.sectionTitle, AiWorkspacesSettingsSection),
    'sub-claude-import': def((t) => t.claudeImport.sectionTitle, ClaudeImportSettingsSection),
    'sub-plaud-import': def((t) => t.plaudImport.sectionTitle, PlaudImportSettingsSection),
    'sub-vault-upkeep': def((t) => t.vaultUpkeep.sectionTitle, VaultUpkeepSettingsSection),
    'sub-find-embeds': def((t) => t.embedScan.settingsTitle, FindEmbedsSettingsSection),
    'sub-export': def((t) => t.settings.export.title, ExportSettingsSection),
    'sub-brand': def((t) => t.settings.brand.title, BrandSettingsSection),
    'sub-quick-commands': def((t) => t.settings.interface.pinnedTitle, QuickCommandsSettingsSection),
    'sub-interface': def((t) => t.settings.interface.title, InterfaceSettingsSection),
    'sub-protected-folders': def((t) => t.protectedFolders.sectionTitle, ProtectedFoldersSettingsSection),
    'sub-privacy': def((t) => t.settingsPages.privacy.changesTitle, PrivacySettingsSection),
    'sub-mobile': def((t) => t.settings.mobile.title, MobileSettingsSection),
    'advanced': def((t) => t.settings.configuration.title, ConfigurationSettingsSection),
};
