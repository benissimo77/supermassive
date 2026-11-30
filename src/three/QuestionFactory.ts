import { BaseScene } from "src/BaseScene";
import { BaseQuestion } from "src/quiz/questions/BaseQuestion";
import { PlayerBaseQuestion } from "src/quiz/questions/PlayerBaseQuestion";
import { BaseQuestionData } from "src/quiz/questions/QuestionTypes";

import MatchingQuestion from "src/quiz/questions/PlayerMatching"; // handles ordering too
import NumberQuestion from "src/quiz/questions/Number";

// The Three player screen borrows quiz question classes: the player drag-and-drop for ordering/matching,
// and the host Number question (which answers through its own player delegate). Both kinds share
// initialize/renderPlayer/onAnswer/destroy, which is all ThreePlayScene uses.
export type ThreeQuestion = BaseQuestion | PlayerBaseQuestion;

export class QuestionFactory {
    private scene: BaseScene;
    private questionTypes: Map<string, new (scene: BaseScene, data: any) => ThreeQuestion>;

    constructor(scene: BaseScene) {
        this.scene = scene;

        this.questionTypes = new Map<string, new (scene: BaseScene, data: any) => ThreeQuestion>([
            ['number-closest', NumberQuestion],
            ['number-average', NumberQuestion],
            ['ordering', MatchingQuestion],
            ['matching', MatchingQuestion]
        ]);
    }

    create(type: string, data: BaseQuestionData): ThreeQuestion | null {

        console.log('QuestionFactory::create:', type, data, this.questionTypes);

        const QuestionClass = this.questionTypes.get(type);
        if (QuestionClass) {
            return new QuestionClass(this.scene, data);
        }

        console.error(`Question type not supported: ${type}`);
        return null;
    }
}
