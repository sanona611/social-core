import type { GameDataSchema } from "./game-data-schema.types.js";
import { GameDataSchemaValidationError, InvalidGameDataSchemaError } from "./game-data-schema.types.js";

const ALLOWED = new Set(["type","properties","required","additionalProperties","items","minItems","maxItems","minLength","maxLength","enum","minimum","maximum"]);
const MAX_SCHEMA_DEPTH = 8;
const MAX_SCHEMA_NODES = 256;
const MAX_KEYS = 128;

export function validateGameDataSchema(schema: unknown): asserts schema is GameDataSchema {
  let nodes = 0;
  const visit = (node: unknown, depth: number): void => {
    nodes++;
    if (nodes > MAX_SCHEMA_NODES || depth > MAX_SCHEMA_DEPTH || !node || typeof node !== "object" || Array.isArray(node)) {
      throw new InvalidGameDataSchemaError("Schema must be a bounded JSON object.");
    }
    const value = node as Record<string, unknown>;
    for (const key of Object.keys(value)) if (!ALLOWED.has(key)) throw new InvalidGameDataSchemaError(`Unsupported schema keyword: ${key}`);
    const types = ["object","array","string","number","integer","boolean","null"];
    if (!types.includes(String(value.type))) throw new InvalidGameDataSchemaError("Schema type is missing or unsupported.");
    const keywordsByType: Record<string, readonly string[]> = {
      object: ["type", "properties", "required", "additionalProperties"],
      array: ["type", "items", "minItems", "maxItems"],
      string: ["type", "minLength", "maxLength", "enum"],
      number: ["type", "minimum", "maximum", "enum"],
      integer: ["type", "minimum", "maximum", "enum"],
      boolean: ["type", "enum"],
      null: ["type"],
    };
    for (const key of Object.keys(value)) {
      if (!keywordsByType[String(value.type)]!.includes(key)) {
        throw new InvalidGameDataSchemaError(`Keyword ${key} is not valid for schema type ${String(value.type)}.`);
      }
    }
    const integerBounds = ["minItems","maxItems","minLength","maxLength"];
    for (const key of integerBounds) {
      const bound = value[key];
      if (bound !== undefined && (typeof bound !== "number" || !Number.isSafeInteger(bound) || bound < 0)) {
        throw new InvalidGameDataSchemaError(`${key} must be a non-negative integer.`);
      }
    }
    for (const key of ["minimum","maximum"]) {
      const bound = value[key];
      if (bound !== undefined && (typeof bound !== "number" || !Number.isFinite(bound))) {
        throw new InvalidGameDataSchemaError(`${key} must be finite.`);
      }
    }
    if (value.enum !== undefined && (!Array.isArray(value.enum) || value.enum.length > 128 || value.enum.some(v => v !== null && !["string","number","boolean"].includes(typeof v)))) {
      throw new InvalidGameDataSchemaError("enum must contain at most 128 scalar values.");
    }
    const enumValues = Array.isArray(value.enum) ? value.enum as unknown[] : undefined;
    if (value.type === "object") {
      if (value.properties !== undefined) {
        if (!value.properties || typeof value.properties !== "object" || Array.isArray(value.properties) || Object.keys(value.properties).length > MAX_KEYS) throw new InvalidGameDataSchemaError("properties must be a bounded object.");
        for (const [key, child] of Object.entries(value.properties as Record<string, unknown>)) {
          if (!key || key.length > 128 || ["__proto__","prototype","constructor"].includes(key)) throw new InvalidGameDataSchemaError("Invalid property name.");
          visit(child, depth + 1);
        }
      }
      if (value.required !== undefined && (!Array.isArray(value.required) || value.required.length > MAX_KEYS || value.required.some(x => typeof x !== "string" || !Object.hasOwn((value.properties ?? {}) as object, x)))) throw new InvalidGameDataSchemaError("required must reference declared properties.");
      if (value.additionalProperties !== undefined && typeof value.additionalProperties !== "boolean") throw new InvalidGameDataSchemaError("additionalProperties must be boolean.");
    } else if (value.type === "array") {
      if (value.items !== undefined) visit(value.items, depth + 1);
    } else if (value.type === "string" && enumValues?.some(v => typeof v !== "string")) {
      throw new InvalidGameDataSchemaError("String enum values must be strings.");
    } else if ((value.type === "number" || value.type === "integer") && enumValues?.some(v => typeof v !== "number" || !Number.isFinite(v))) {
      throw new InvalidGameDataSchemaError("Numeric enum values must be finite numbers.");
    } else if (value.type === "boolean" && enumValues?.some(v => typeof v !== "boolean")) {
      throw new InvalidGameDataSchemaError("Boolean enum values must be booleans.");
    }
    if (value.minimum !== undefined && value.maximum !== undefined && Number(value.minimum) > Number(value.maximum)) throw new InvalidGameDataSchemaError("minimum cannot exceed maximum.");
    if (value.minLength !== undefined && value.maxLength !== undefined && Number(value.minLength) > Number(value.maxLength)) throw new InvalidGameDataSchemaError("minLength cannot exceed maxLength.");
    if (value.minItems !== undefined && value.maxItems !== undefined && Number(value.minItems) > Number(value.maxItems)) throw new InvalidGameDataSchemaError("minItems cannot exceed maxItems.");
  };
  visit(schema, 0);
}

export function assertGameDataSchemaValue(schema: GameDataSchema, value: unknown, path = "$", depth = 0): void {
  if (depth > MAX_SCHEMA_DEPTH) throw new GameDataSchemaValidationError(`${path}: maximum validation depth exceeded.`);
  const fail = () => { throw new GameDataSchemaValidationError(`${path}: value does not match schema type ${schema.type}.`); };
  if (schema.type === "null") { if (value !== null) fail(); return; }
  if (schema.type === "boolean" || schema.type === "string" || schema.type === "number" || schema.type === "integer") {
    const ok = schema.type === "integer" ? typeof value === "number" && Number.isSafeInteger(value) : schema.type === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === schema.type;
    if (!ok) fail();
    if ("enum" in schema && schema.enum && !schema.enum.includes(value as never)) fail();
    if (schema.type === "string" && ((schema.minLength !== undefined && (value as string).length < schema.minLength) || (schema.maxLength !== undefined && (value as string).length > schema.maxLength))) fail();
    if ((schema.type === "number" || schema.type === "integer") && ((schema.minimum !== undefined && (value as number) < schema.minimum) || (schema.maximum !== undefined && (value as number) > schema.maximum))) fail();
    return;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) fail();
    const arrayValue = value as unknown[];
    if ((schema.minItems !== undefined && arrayValue.length < schema.minItems) ||
        (schema.maxItems !== undefined && arrayValue.length > schema.maxItems)) fail();
    if (schema.items) arrayValue.forEach((item: unknown, i: number) =>
      assertGameDataSchemaValue(schema.items!, item, `${path}[${i}]`, depth + 1));
    return;
  }
  if (schema.type !== "object") fail();
  const objectSchema = schema as Extract<GameDataSchema, { readonly type: "object" }>;
  if (!value || typeof value !== "object" || Array.isArray(value)) fail();
  const record = value as Record<string, unknown>;
  for (const key of objectSchema.required ?? []) if (!Object.hasOwn(record, key)) throw new GameDataSchemaValidationError(`${path}.${key}: required property is missing.`);
  for (const [key, child] of Object.entries(record)) {
    const childSchema = objectSchema.properties?.[key];
    if (!childSchema) { if (objectSchema.additionalProperties === false) throw new GameDataSchemaValidationError(`${path}.${key}: additional property is not allowed.`); continue; }
    assertGameDataSchemaValue(childSchema, child, `${path}.${key}`, depth + 1);
  }
}
