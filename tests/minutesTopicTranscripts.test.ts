/** Making the minutes with a topic that holds only a transcript: the topic, and so what was said in it, must reach the AI. */
import { MinutesCreationModal } from '../src/ui/modals/MinutesCreationModal';
import { SectionRegistryController } from '../src/services/minutes/sectionRegistryController';

type Submit = { handleSubmit(this: unknown): Promise<void> };

it('keeps a topic whose only source is a transcript, and drops one without any', async () => {
    const sectionRegistry = new SectionRegistryController();
    const added = sectionRegistry.addTopic('Budget');
    sectionRegistry.addTopic('Empty');
    if (!added.ok) throw new Error(added.error);
    const generateMultiSegmentMinutes = vi.fn().mockRejectedValue(new Error('far enough'));
    const overlay = { querySelector: () => null, remove: () => undefined };
    const modal = Object.assign(Object.create(MinutesCreationModal.prototype) as object, {
        sectionRegistry,
        transcriptItems: [{ sectionId: added.value.id, text: 'We spend less on paint.' }],
        docController: { getDocuments: () => [] },
        state: { agenda: '', participants: '', speakerReview: { kind: 'not-required' } },
        plugin: { settings: {}, t: { minutes: {}, messages: {} } },
        minutesService: { generateMultiSegmentMinutes },
        validateRequiredFields: () => true,
        buildEffectiveTranscript: () => '',
        getExtractedContextText: () => '',
        getDictionaryContent: () => Promise.resolve(''),
        showGeneratingOverlay: () => overlay,
        getOutputFolder: () => 'Out',
        buildSegmentsFromState: () => sectionRegistry.listTopics().map((topic) => topic.name),
    });
    await (modal as unknown as Submit).handleSubmit().catch(() => undefined);
    expect(generateMultiSegmentMinutes.mock.calls[0]?.[0].segments).toEqual(['Budget']);
});
