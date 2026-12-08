import { z } from 'zod';

import type { QuestionInfo } from '../questions.js';
import type { JsonObject } from '../../shared/json-values.js';
import { AGY_PLAN_QUESTION_PREFIX } from './interaction-signals.js';

const text = z.string().refine((value) => value.trim().length > 0);
const option = z.object({ const: text, title: text });
const choices = z.array(option).min(1).refine((values) => (
  new Set(values.map(({ const: value }) => value)).size === values.length
  && new Set(values.map(({ title }) => title)).size === values.length
));
const field = z.discriminatedUnion('type', [
  z.object({ type: z.literal('string'), title: text, oneOf: choices }),
  z.object({ type: z.literal('array'), title: text, items: z.object({ anyOf: choices }) }),
]);
export const acpQuestionRequest = z.object({
  mode: z.literal('form'),
  sessionId: z.string(),
  toolCallId: z.string().min(1),
  requestedSchema: z.object({ type: z.literal('object'), properties: z.record(z.string(), z.unknown()) }),
});

type AcpQuestionRequest = z.infer<typeof acpQuestionRequest>;

interface QuestionField {
  name: string;
  otherName: string;
  question: string;
  multiple: boolean;
  options: z.infer<typeof choices>;
}

const otherField = z.object({ type: z.literal('string') });

export const parseAgyAcpQuestions = (properties: AcpQuestionRequest['requestedSchema']['properties']) => {
  const fields: QuestionField[] = [];
  const keys = Object.keys(properties);
  if (!keys.length || keys.length % 2 !== 0) return null;
  for (let index = 1; index <= keys.length / 2; index += 1) {
    const name = 'q' + index;
    const otherName = name + '_other';
    const parsed = field.safeParse(properties[name]);
    if (!parsed.success || !otherField.safeParse(properties[otherName]).success) return null;
    const data = parsed.data;
    const options = data.type === 'array' ? data.items.anyOf : data.oneOf;
    fields.push({ name, otherName, question: data.title, multiple: data.type === 'array', options });
  }

  const first = fields[0];
  if (!first) return null;
  const markedPlan = fields.length === 1 && first.question.startsWith(AGY_PLAN_QUESTION_PREFIX)
    && first.question.slice(AGY_PLAN_QUESTION_PREFIX.length).trim().length > 0 && !first.multiple
    && first.options.length === 2 && first.options[0]?.title === 'build' && first.options[1]?.title === 'plan';
  if (!markedPlan && fields.some(({ question }) => question.startsWith('<openchamber-plan-'))) return null;

  const questions: QuestionInfo[] = fields.map(({ question, multiple, options }) => ({
    question,
    header: '',
    multiple,
    options: options.map(({ title }) => ({ label: title, description: '' })),
  }));

  return {
    markedPlan,
    questions,
    answer(answers: string[][]): JsonObject | null {
      if (answers.length !== fields.length) return null;
      const content: JsonObject = {};
      for (const [index, { name, otherName, multiple, options }] of fields.entries()) {
        const answer = answers[index];
        if (!answer?.length || (!multiple && answer.length !== 1)
          || new Set(answer).size !== answer.length || answer.some((value) => !value.trim())) return null;
        const selected: string[] = [];
        let other: string | undefined;
        for (const value of answer) {
          const choice = options.find(({ title }) => title === value);
          if (choice) selected.push(choice.const);
          else if (other === undefined) other = value;
          else return null;
        }
        if (multiple && selected.length) content[name] = selected;
        if (!multiple && selected[0] !== undefined) content[name] = selected[0];
        if (other !== undefined) content[otherName] = other;
      }
      return content;
    },
  };
};
