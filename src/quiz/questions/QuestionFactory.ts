import { BaseScene } from "src/BaseScene";
import { BaseQuestion } from "./BaseQuestion";
import { BaseQuestionData, MultipleChoiceQuestionData } from "./QuestionTypes";

import MultipleChoiceQuestion from "./MultipleChoice";
import TrueFalseQuestion from "./TrueFalse";
import OrderingQuestion from "./Ordering";
import ImageOrderingQuestion from "./ImageOrdering";
import TextQuestion from "./Text";
import PlayerTextQuestion from "./PlayerText";
import PlayerNumberQuestion from "./PlayerNumber";
import PlayerTrueFalseQuestion from "./PlayerTrueFalse";
import PlayerMultipleChoiceQuestion from "./PlayerMultipleChoice";
import PlayerHotspotQuestion from "./PlayerHotspot";
import PlayerMatchingQuestion from "./PlayerMatching";
import { getMatchingItems } from "./matchingItems";
import PlayerDrawQuestion from "./PlayerDraw";
import NumberQuestion from "./Number";
import HotspotQuestion from "./Hotspot";
import DrawQuestion from "./Draw";

export class QuestionFactory {
    private scene: BaseScene;
    private questionTypes: Map<string, any>;

    constructor(scene: BaseScene) {
        this.scene = scene;

        // Initialize the map
        this.questionTypes = new Map<string, any>([
            ['multiple-choice', MultipleChoiceQuestion],
            ['true-false', TrueFalseQuestion],
            ['text', TextQuestion],
            ['number-exact', NumberQuestion],
            ['number-closest', NumberQuestion],
            ['number-average', NumberQuestion],
            ['ordering', OrderingQuestion],
            ['matching', OrderingQuestion],
            ['hotspot', HotspotQuestion],
            ['point-it-out', HotspotQuestion],
            ['draw', DrawQuestion],
        ]);
    }

    create(type: string, data: BaseQuestionData): any {
        console.log(`QuestionFactory.create: type=${type}, scene.TYPE=${this.scene.TYPE}`);

        // --- PILOT MIGRATION INTERCEPT ---
        if (this.scene.TYPE === 'play') {
            return this.createPlayerVersion(type, data);
        }

        // Get the constructor from the map
        let QuestionClass = this.questionTypes.get(type);

        // If it's an ordering or matching question and it has populated images, promote it to ImageOrdering
        if (type === 'ordering' || type === 'matching') {
            const q: any = data;
            let hasImages = false;
            if (type === 'ordering') {
                hasImages = Array.isArray(q.itemImages) && q.itemImages.some((url: string) => url && String(url).trim().length > 0);
            } else {
                // matching - square image layout when either side has an image, else text towers
                hasImages = getMatchingItems(q).square;
            }
            QuestionClass = hasImages ? ImageOrderingQuestion : OrderingQuestion;
        }

        if (QuestionClass) {
            return new QuestionClass(this.scene, data);
        }

        console.error(`Question type not supported: ${type}`);

        // Return a fallback question
        return new MultipleChoiceQuestion(this.scene, {
            ...data,
            type: 'multiple-choice',
            options: ['Error: Unknown question type']
        } as MultipleChoiceQuestionData);
    }

    // Used directly by BaseQuestion.ts to compose an interactive answer-collection
    // delegate for the host's own screen in solo mode - same classes real players
    // already use, reused as-is, not duplicated.
    createPlayerDelegate(type: string, data: BaseQuestionData): any {
        return this.createPlayerVersion(type, data);
    }

    private createPlayerVersion(type: string, data: BaseQuestionData): any {
        if (type === 'text') {
            return new PlayerTextQuestion(this.scene, data as any);
        }
        if (type === 'true-false') {
            return new PlayerTrueFalseQuestion(this.scene, data as any);
        }
        if (type === 'multiple-choice') {
            return new PlayerMultipleChoiceQuestion(this.scene, data as any);
        }
        if (type === 'hotspot' || type === 'point-it-out') {
            return new PlayerHotspotQuestion(this.scene, data as any);
        }
        if (type === 'draw') {
            return new PlayerDrawQuestion(this.scene, data as any);
        }
        if (['number-exact', 'number-closest', 'number-average'].includes(type)) {
            return new PlayerNumberQuestion(this.scene, data as any);
        }
        if (type === 'ordering' || type === 'matching') {
            // Drag-and-drop for both, text and/or image items, square and rectangular (see PlayerMatching)
            return new PlayerMatchingQuestion(this.scene, data as any);
        }

        console.error(`QuestionFactory.createPlayerVersion: Question type not supported: ${type}`);
        return new PlayerMultipleChoiceQuestion(this.scene, {
            ...data,
            type: 'multiple-choice',
            options: ['Error: Unknown question type']
        } as any);
    }
}
