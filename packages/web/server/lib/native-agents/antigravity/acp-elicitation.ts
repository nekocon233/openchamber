import type { FormBooleanField, FormField, FormMultiselectField, FormStringField } from '@opencode/client';
import { z } from 'zod';

import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import type { NativeElicitation } from '../questions.js';

const title = z.string().max(1600).nullish();
const description = z.string().max(8000).nullish();
const common = { title, description };
const size = z.number().int().nonnegative().nullish();
const choices = z.array(z.string().max(4000)).min(1).max(128);
const titledChoices = z.array(z.object({ const: z.string().max(4000), title: z.string().max(1600), description })).min(1).max(128);
const numeric = { minimum: z.number().nullish(), maximum: z.number().nullish(), default: z.number().nullish() };
const format = z.enum(['email', 'uri', 'date', 'date-time']);

const property = z.discriminatedUnion('type', [
  z.object({ ...common, type: z.literal('string'), enum: choices.nullish(), oneOf: titledChoices.nullish(),
    minLength: size, maxLength: size, format: format.nullish(), default: z.string().nullish() }),
  z.object({ ...common, type: z.enum(['number', 'integer']), ...numeric }),
  z.object({ ...common, type: z.literal('boolean'), default: z.boolean().nullish() }),
  z.object({ ...common, type: z.literal('array'), minItems: size, maxItems: size, default: z.array(z.string()).max(128).nullish(),
    items: z.union([z.object({ anyOf: titledChoices }), z.object({ type: z.literal('string'), enum: choices })]) }),
]);

export const acpElicitationRequest = z.object({
  mode: z.literal('form'),
  sessionId: z.string().min(1),
  toolCallId: z.string().min(1).nullish(),
  message: description,
  requestedSchema: z.object({
    type: z.literal('object'), title, description,
    properties: z.record(z.string().min(1).max(256), z.json()).default({}),
    required: z.array(z.string()).max(64).nullish(),
  }),
});

type Property = z.infer<typeof property>;
type Choice = { value: string; label: string; description?: string };
const options = (labels: string[] | null | undefined, named: z.infer<typeof titledChoices> | null | undefined): Choice[] | undefined => (
  named?.map(({ const: value, title, description }) => {
    const choice: Choice = { value, label: title };
    if (description) choice.description = description;
    return choice;
  })
    ?? labels?.map((value) => ({ value, label: value }))
);

type FormEntry = {
  name: string;
  field: Exclude<FormField, { type: 'external' }>;
  decode: (answer: string[]) => JsonValue | undefined;
};

const checksByFormat = {
  email: z.email(), uri: z.url(), date: z.iso.date(), 'date-time': z.iso.datetime({ offset: true }),
};

const formEntry = (name: string, item: Property, key: string, required: boolean): FormEntry => {
  const common: Pick<FormStringField, 'key' | 'required' | 'title' | 'description'> = { key, required, title: item.title || name };
  if (item.description) common.description = item.description;
  switch (item.type) {
    case 'boolean': {
      const field: FormBooleanField = { ...common, type: 'boolean' };
      if (item.default != null) field.default = item.default;
      return { name, field, decode: (answer) => answer.length === 1 && ['true', 'false'].includes(answer[0] ?? '') ? answer[0] === 'true' : undefined };
    }
    case 'number':
    case 'integer': {
      const schema = (item.type === 'integer' ? z.number().int() : z.number()).min(item.minimum ?? -Infinity).max(item.maximum ?? Infinity);
      const field: Extract<FormField, { type: 'number' | 'integer' }> = { ...common, type: item.type };
      if (item.minimum != null) field.minimum = item.minimum;
      if (item.maximum != null) field.maximum = item.maximum;
      const initial = schema.safeParse(item.default).data;
      if (initial !== undefined) field.default = initial;
      return { name, field, decode: ([answer, ...rest]) => answer?.trim() && rest.length === 0 ? schema.safeParse(Number(answer)).data : undefined };
    }
    case 'array': {
      const choices = ('anyOf' in item.items ? options(undefined, item.items.anyOf) : options(item.items.enum, undefined)) ?? [];
      const selected = new Set(choices.map(({ value }) => value));
      const schema = z.array(z.string()).min(item.minItems ?? 0).max(item.maxItems ?? choices.length)
        .refine((values) => values.every((value) => selected.has(value)) && new Set(values).size === values.length);
      const initial = schema.safeParse(item.default).data;
      const field: FormMultiselectField = { ...common, type: 'multiselect', options: choices };
      if (item.minItems != null) field.minItems = item.minItems;
      if (item.maxItems != null) field.maxItems = item.maxItems;
      if (initial !== undefined) field.default = initial;
      return { name, field, decode: (answer) => schema.safeParse(answer).data };
    }
    case 'string': {
      const choices = options(item.enum, item.oneOf);
      const selected = choices && new Set(choices.map(({ value }) => value));
      const schema = z.string().min(item.minLength ?? 0).max(item.maxLength ?? Infinity).refine((value) => (
        (!selected || selected.has(value)) && (!item.format || checksByFormat[item.format].safeParse(value).success)
      ));
      const initial = schema.safeParse(item.default).data;
      const field: FormStringField = { ...common, type: 'string' };
      if (choices) {
        field.options = choices;
        field.custom = false;
      }
      if (item.format) field.format = item.format;
      if (item.minLength != null) field.minLength = item.minLength;
      if (item.maxLength != null) field.maxLength = item.maxLength;
      if (initial !== undefined) field.default = initial;
      return { name, field, decode: (answer) => answer.length === 1 ? schema.safeParse(answer[0]).data : undefined };
    }
  }
};

export const parseAgyAcpElicitation = ({ message, requestedSchema }: z.infer<typeof acpElicitationRequest>) => {
  const entries: FormEntry[] = [];
  const { properties, required } = requestedSchema;
  const keys = Object.keys(properties);
  if (keys.length > 64 || required?.some((key) => !Object.hasOwn(properties, key))) return null;
  for (const [index, name] of keys.entries()) {
    const parsed = property.safeParse(properties[name]);
    if (!parsed.success) return null;
    entries.push(formEntry(name, parsed.data, `acp-field-${index}`, required?.includes(name) === true));
  }
  const form: NativeElicitation = {
    title: message?.trim() || requestedSchema.title?.trim() || requestedSchema.description?.trim() || '',
    fields: entries.map(({ field }) => field),
  };
  return {
    form,
    answer(answers: string[][]): JsonObject | null {
      if (answers.length > entries.length) return null;
      const content: Array<[string, JsonValue]> = [];
      for (const [index, { name, field, decode }] of entries.entries()) {
        const answer = answers[index];
        if (!answer?.length && !field.required) continue;
        const value = decode(answer ?? []);
        if (value === undefined) return null;
        content.push([name, value]);
      }
      return Object.fromEntries(content);
    },
  };
};
