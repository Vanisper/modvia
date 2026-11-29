import {
  Codec,
  Field,
  type CodecDescriptor,
  type CodecOrField,
  type LiteralValue,
  type StandardCodec,
} from "modvia/codec";
import type {
  JsonSchemaObject,
  JsonSchemaSide,
  JsonSchemaTarget,
  ToJsonSchemaOptions,
} from "./types.ts";

const DRAFT_2020_12_URI = "https://json-schema.org/draft/2020-12/schema";
const DRAFT_07_URI = "http://json-schema.org/draft-07/schema#";
const ISO_TIME_PATTERN = "^(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?$";
const FINITE_NUMBER_TEXT_PATTERN = "^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?$";
const AUTHORITY_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:", "ftp:"]);
const UNSUPPORTED_SCHEMA_REGEX_FLAGS = /[imsv]/;

const extendedOrigins = new WeakMap<object, StandardCodec>();

/** 登记经 withJsonSchema 包装的实例与其源 Codec 的对应关系，确保自引用递归环共享同一节点身份 */
export function registerExtendedOrigin(extended: object, origin: StandardCodec): void {
  let root: StandardCodec = origin;
  while (extendedOrigins.has(root)) {
    root = extendedOrigins.get(root)!;
  }
  extendedOrigins.set(extended, root);
}

function unwrapOrigin(codec: StandardCodec): StandardCodec {
  let current = codec;
  while (extendedOrigins.has(current)) {
    current = extendedOrigins.get(current)!;
  }
  return current;
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key !== "__proto__" && !(key in target)) {
    target[key] = value;
    return;
  }
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

interface ConversionContext {
  readonly target: JsonSchemaTarget;
  readonly additionalProperties: boolean | undefined;
  readonly strict: boolean;
  readonly activeStack: Set<string>;
  readonly defNames: Map<string, string>;
  readonly defs: Map<string, JsonSchemaObject>;
  readonly codecIds: WeakMap<object, number>;
  nextCodecId: number;
  nextDefIndex: number;
}

/**
 * 将任意标准 Modvia Codec、Field 或 Model 导出为标准 JSON Schema / OpenAPI Schema 对象
 *
 * @description 默认导出外部传输侧（side: "dto"），自动应用字段 .alias() / 模型级 alias 策略、默认值可选化及传输层字符串格式
 */
export function toJsonSchema(
  codec: CodecOrField,
  options: ToJsonSchemaOptions = {},
): JsonSchemaObject {
  const target = normalizeTarget(options.target ?? "draft-2020-12");
  const side: JsonSchemaSide = options.side ?? "dto";
  const includeSchemaUri = options.includeSchemaUri ?? true;
  const additionalProperties = options.additionalProperties;
  const strict = Boolean(options.strict);

  const context: ConversionContext = {
    target,
    additionalProperties,
    strict,
    activeStack: new Set(),
    defNames: new Map(),
    defs: new Map(),
    codecIds: new WeakMap(),
    nextCodecId: 1,
    nextDefIndex: 0,
  };

  const rootBody = convertNode(codec, side, context);
  const defsKey = target === "draft-07" ? "definitions" : "$defs";

  const output: JsonSchemaObject = {};
  if (includeSchemaUri && target === "draft-2020-12") {
    output.$schema = DRAFT_2020_12_URI;
  } else if (includeSchemaUri && target === "draft-07") {
    output.$schema = DRAFT_07_URI;
  }

  for (const key of Object.keys(rootBody)) {
    setOwnProperty(output, key, rootBody[key]);
  }

  if (context.defs.size > 0) {
    const defsObject: Record<string, JsonSchemaObject> = {};
    for (const [name, schema] of context.defs) {
      setOwnProperty(defsObject, name, schema);
    }
    setOwnProperty(output, defsKey, defsObject);
  }

  return output;
}

function normalizeTarget(raw: string): JsonSchemaTarget {
  if (raw === "draft-2020-12" || raw === "draft-07" || raw === "openapi-3.0") {
    return raw;
  }
  throw new RangeError(
    `Unsupported JSON Schema target "${raw}"; supported targets are "draft-2020-12", "draft-07", and "openapi-3.0"`,
  );
}

function getNodeKey(
  codec: StandardCodec,
  side: JsonSchemaSide,
  context: ConversionContext,
): string {
  const targetObj = unwrapOrigin(codec);
  let id = context.codecIds.get(targetObj);
  if (id === undefined) {
    id = context.nextCodecId++;
    context.codecIds.set(targetObj, id);
  }
  return `${id}:${side}`;
}

function makeRef(defName: string, target: JsonSchemaTarget): JsonSchemaObject {
  const prefix = target === "draft-07" ? "#/definitions" : "#/$defs";
  return { $ref: `${prefix}/${defName}` };
}

function attachDescription(
  schema: JsonSchemaObject,
  description: string | undefined,
  target: JsonSchemaTarget,
): JsonSchemaObject {
  if (description === undefined) return schema;
  if ("$ref" in schema && (target === "draft-07" || target === "openapi-3.0")) {
    return { allOf: [schema], description };
  }
  return { ...schema, description };
}

function convertNode(
  codec: CodecOrField,
  side: JsonSchemaSide,
  context: ConversionContext,
): JsonSchemaObject {
  if (Field.is(codec)) {
    const innerSchema = convertNode(codec.codec, side, context);
    return attachDescription(innerSchema, codec.description, context.target);
  }

  const descriptor = Codec.inspect(codec);

  // lazy 节点先穿透到实际目标 Codec，再统一按目标身份检测递归环
  if (descriptor.kind === "lazy") {
    const resolvedSchema = convertNode(descriptor.resolve(), side, context);
    return attachDescription(resolvedSchema, descriptor.description, context.target);
  }

  const nodeKey = getNodeKey(codec, side, context);
  const existingDef = context.defNames.get(nodeKey);
  if (existingDef !== undefined && context.defs.has(existingDef)) {
    return makeRef(existingDef, context.target);
  }

  if (context.activeStack.has(nodeKey)) {
    if (context.target === "openapi-3.0") {
      throw new TypeError(
        'Recursive schemas require local $defs which are not supported in standalone target "openapi-3.0"; use "draft-2020-12" or "draft-07"',
      );
    }
    let defName = existingDef;
    if (defName === undefined) {
      defName = `def_${context.nextDefIndex++}`;
      context.defNames.set(nodeKey, defName);
    }
    return makeRef(defName, context.target);
  }

  context.activeStack.add(nodeKey);
  let built: JsonSchemaObject;
  try {
    built = convertDescriptor(descriptor, side, context);
  } finally {
    context.activeStack.delete(nodeKey);
  }

  const assignedDef = context.defNames.get(nodeKey);
  if (assignedDef !== undefined) {
    context.defs.set(assignedDef, built);
    return makeRef(assignedDef, context.target);
  }

  return built;
}

function convertDescriptor(
  descriptor: CodecDescriptor,
  side: JsonSchemaSide,
  context: ConversionContext,
): JsonSchemaObject {
  const schema = buildDescriptorSchema(descriptor, side, context);
  return attachDescription(schema, descriptor.description, context.target);
}

function buildProtocolPattern(protocols: readonly string[]): string {
  const branches = protocols.map((protocol) => {
    const schemeBody = protocol.endsWith(":") ? protocol.slice(0, -1) : protocol;
    const normalizedScheme = `${schemeBody.toLowerCase()}:`;
    const caseInsensitiveScheme = schemeBody
      .split("")
      .map((ch) => {
        const lower = ch.toLowerCase();
        const upper = ch.toUpperCase();
        return lower !== upper ? `[${lower}${upper}]` : escapeRegexChar(ch);
      })
      .join("");
    return AUTHORITY_PROTOCOLS.has(normalizedScheme)
      ? `${caseInsensitiveScheme}://[^/\\\\\\s]`
      : `${caseInsensitiveScheme}:`;
  });
  return `^(?:${branches.join("|")})`;
}

function escapeRegexChar(ch: string): string {
  return /[.+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

function extractStaticStringKeys(codec: StandardCodec): readonly string[] | undefined {
  const descriptor = Codec.inspect(codec);
  if (descriptor.kind === "literal") {
    return descriptor.values.every((v): v is string => typeof v === "string")
      ? descriptor.values
      : undefined;
  }
  if (descriptor.kind === "or") {
    if (!descriptor.literals.every((v): v is string => typeof v === "string")) {
      return undefined;
    }
    const inner = extractStaticStringKeys(descriptor.base);
    if (inner === undefined) return undefined;
    return [...new Set([...inner, ...descriptor.literals])];
  }
  return undefined;
}

function buildDescriptorSchema(
  descriptor: CodecDescriptor,
  side: JsonSchemaSide,
  context: ConversionContext,
): JsonSchemaObject {
  switch (descriptor.kind) {
    case "string": {
      const schema: JsonSchemaObject = { type: "string" };
      // DTO 入参侧若开启了对称 trim，原始传输字符串允许携带首尾空白，长度、正则与邮箱词法仅对裁剪后结果成立
      if (side === "dto" && descriptor.trim === true) {
        return schema;
      }

      const patterns: string[] = [];
      if (descriptor.format === "time") {
        patterns.push(ISO_TIME_PATTERN);
      } else if (descriptor.format !== undefined) {
        schema.format = descriptor.format;
      }

      if (descriptor.minLength !== undefined) schema.minLength = descriptor.minLength;
      if (descriptor.maxLength !== undefined) schema.maxLength = descriptor.maxLength;

      if (descriptor.protocols !== undefined && descriptor.protocols.length > 0) {
        patterns.push(buildProtocolPattern(descriptor.protocols));
      }

      if (descriptor.pattern !== undefined) {
        if (
          descriptor.patternFlags !== undefined &&
          UNSUPPORTED_SCHEMA_REGEX_FLAGS.test(descriptor.patternFlags)
        ) {
          if (context.strict) {
            throw new TypeError(
              `Regular expression flags "${descriptor.patternFlags}" cannot be represented in JSON Schema pattern`,
            );
          }
        } else {
          patterns.push(descriptor.pattern);
        }
      }

      if (patterns.length === 1) {
        schema.pattern = patterns[0];
      } else if (patterns.length > 1) {
        schema.allOf = patterns.map((pattern) => ({ pattern }));
      }
      return schema;
    }
    case "number":
    case "integer": {
      const schema: JsonSchemaObject = { type: descriptor.kind };
      if (descriptor.min !== undefined) schema.minimum = descriptor.min;
      if (descriptor.max !== undefined) schema.maximum = descriptor.max;
      if (descriptor.exclusiveMin !== undefined) {
        if (context.target === "openapi-3.0") {
          schema.minimum = descriptor.exclusiveMin;
          schema.exclusiveMinimum = true;
        } else {
          schema.exclusiveMinimum = descriptor.exclusiveMin;
        }
      }
      if (descriptor.exclusiveMax !== undefined) {
        if (context.target === "openapi-3.0") {
          schema.maximum = descriptor.exclusiveMax;
          schema.exclusiveMaximum = true;
        } else {
          schema.exclusiveMaximum = descriptor.exclusiveMax;
        }
      }
      return schema;
    }
    case "bigint": {
      if (context.strict) {
        throw new TypeError(
          "Native bigint cannot be represented in strict JSON Schema; use bigint().fromString() for string wire representation",
        );
      }
      return {};
    }
    case "numericString": {
      if (side === "dto") {
        return {
          type: "string",
          pattern: descriptor.numericKind === "number" ? FINITE_NUMBER_TEXT_PATTERN : "^[+-]?\\d+$",
        };
      }
      if (descriptor.numericKind === "bigint") {
        if (context.strict) {
          throw new TypeError(
            "Native bigint cannot be represented in strict JSON Schema; use bigint().fromString() for string wire representation",
          );
        }
        return {};
      }
      return { type: descriptor.numericKind };
    }
    case "boolean":
      return { type: "boolean" };
    case "booleanString": {
      if (side === "data") return { type: "boolean" };
      if (descriptor.caseSensitive) {
        return {
          type: "string",
          enum: [...new Set([...descriptor.truthy, ...descriptor.falsy])],
        };
      }
      return { type: "string" };
    }
    case "unknown":
      return {};
    case "literal":
      return convertLiterals(descriptor.values, context);
    case "datetime": {
      if (side === "dto") {
        return { type: "string", format: "date-time" };
      }
      if (context.strict) {
        throw new TypeError(
          'Native Date on "data" side cannot be represented in strict JSON Schema',
        );
      }
      return {};
    }
    case "json":
      return side === "dto" ? { type: "string" } : {};
    case "array": {
      const schema: JsonSchemaObject = {
        type: "array",
        items: convertNode(descriptor.item, side, context),
      };
      if (descriptor.minLength !== undefined) schema.minItems = descriptor.minLength;
      if (descriptor.maxLength !== undefined) schema.maxItems = descriptor.maxLength;
      return schema;
    }
    case "tuple": {
      if (context.target === "openapi-3.0") {
        throw new TypeError(
          'Positional tuple schemas are not supported in target "openapi-3.0"; use "draft-2020-12" or "draft-07"',
        );
      }
      const itemSchemas = descriptor.items.map((item) => convertNode(item, side, context));
      if (context.target === "draft-2020-12") {
        return {
          type: "array",
          prefixItems: itemSchemas,
          minItems: itemSchemas.length,
          maxItems: itemSchemas.length,
        };
      }
      return {
        type: "array",
        items: itemSchemas,
        minItems: itemSchemas.length,
        maxItems: itemSchemas.length,
        additionalItems: false,
      };
    }
    case "record": {
      const valueSchema = convertNode(descriptor.value, side, context);
      if (descriptor.key === undefined) {
        return {
          type: "object",
          additionalProperties: valueSchema,
        };
      }
      if (context.target === "openapi-3.0") {
        const literalKeys = extractStaticStringKeys(descriptor.key);
        if (literalKeys !== undefined) {
          const properties: Record<string, JsonSchemaObject> = {};
          for (const key of literalKeys) {
            setOwnProperty(
              properties,
              key,
              cloneCustomSchema(valueSchema, context) as JsonSchemaObject,
            );
          }
          return {
            type: "object",
            properties,
            additionalProperties: false,
          };
        }
        if (context.strict) {
          throw new TypeError(
            'Constrained record key schemas (propertyNames) are not supported in strict target "openapi-3.0"',
          );
        }
        return {
          type: "object",
          additionalProperties: valueSchema,
        };
      }
      const keySchema = convertNode(descriptor.key, side, context);
      return {
        type: "object",
        propertyNames: keySchema,
        additionalProperties: valueSchema,
      };
    }
    case "or": {
      const baseSchema = convertNode(descriptor.base, side, context);
      if (
        context.target === "openapi-3.0" &&
        descriptor.literals.length === 1 &&
        descriptor.literals[0] === null &&
        typeof baseSchema.type === "string"
      ) {
        if (Array.isArray(baseSchema.enum)) {
          const enumWithNull = baseSchema.enum.includes(null)
            ? [...(baseSchema.enum as unknown[])]
            : [...(baseSchema.enum as unknown[]), null];
          return { ...baseSchema, enum: enumWithNull, nullable: true };
        }
        return { ...baseSchema, nullable: true };
      }
      const literalBranches = descriptor.literals.map((lit) => convertSingleLiteral(lit, context));
      return { anyOf: [baseSchema, ...literalBranches] };
    }
    case "union": {
      return {
        anyOf: descriptor.branches.map((branch) => convertNode(branch, side, context)),
      };
    }
    case "taggedUnion": {
      return {
        oneOf: descriptor.branches.map((branch) => convertNode(branch, side, context)),
      };
    }
    case "model": {
      const properties: Record<string, JsonSchemaObject> = {};
      const required: string[] = [];

      for (const [internalKey, entry] of Object.entries(descriptor.fields)) {
        const fieldMeta = Field.is(entry) ? entry : undefined;
        const propName =
          side === "dto" && typeof fieldMeta?.source === "string" ? fieldMeta.source : internalKey;
        const presence = fieldMeta?.presence ?? "required";

        setOwnProperty(properties, propName, convertNode(entry, side, context));

        if (presence === "required" || (side === "data" && presence === "defaulted")) {
          required.push(propName);
        }
      }

      const additionalProps = descriptor.strict ? false : context.additionalProperties;
      return {
        type: "object",
        properties,
        ...(required.length > 0 ? { required } : {}),
        ...(additionalProps !== undefined ? { additionalProperties: additionalProps } : {}),
      };
    }
    case "refined": {
      // 精化步骤为不透明运行时约束，Schema 按内层结构诚实导出
      return convertNode(descriptor.inner, side, context);
    }
    case "pipe": {
      return side === "dto"
        ? convertNode(descriptor.first, "dto", context)
        : convertNode(descriptor.second, "data", context);
    }
    case "lazy": {
      return convertNode(descriptor.resolve(), side, context);
    }
    case "custom": {
      const schemaFragment = side === "dto" ? descriptor.encodedSchema : descriptor.decodedSchema;
      if (schemaFragment !== undefined) {
        return cloneCustomSchema(schemaFragment, context) as JsonSchemaObject;
      }
      if (context.strict) {
        throw new TypeError(
          `Custom codec${descriptor.format ? ` (${descriptor.format})` : ""} has no JSON Schema metadata in strict mode`,
        );
      }
      return {};
    }
  }
}

function cloneCustomSchema(value: unknown, context: ConversionContext): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cloneCustomSchema(item, context));
  }
  if (typeof value === "object" && value !== null) {
    const source = value as Record<string, unknown>;
    if (context.target === "openapi-3.0") {
      return cloneCustomSchemaForOpenApi30(source, context);
    }
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      setOwnProperty(copy, key, cloneCustomSchema(source[key], context));
    }
    return copy;
  }
  return value;
}

function cloneCustomSchemaForOpenApi30(
  source: Record<string, unknown>,
  context: ConversionContext,
): Record<string, unknown> {
  if ("const" in source) {
    const constVal = source.const;
    if (
      constVal === null ||
      typeof constVal === "string" ||
      typeof constVal === "number" ||
      typeof constVal === "boolean"
    ) {
      return convertSingleLiteral(constVal, context);
    }
  }
  if (source.type === "null") {
    return convertSingleLiteral(null, context);
  }

  const copy: Record<string, unknown> = {};
  let numericExclusiveMin: number | undefined;
  let numericExclusiveMax: number | undefined;

  for (const key of Object.keys(source)) {
    const val = source[key];
    if (key === "exclusiveMinimum" && typeof val === "number") {
      numericExclusiveMin = val;
      continue;
    }
    if (key === "exclusiveMaximum" && typeof val === "number") {
      numericExclusiveMax = val;
      continue;
    }
    if (key === "type" && Array.isArray(val)) {
      const nonNullTypes = val.filter((t): t is string => typeof t === "string" && t !== "null");
      if (val.includes("null") && nonNullTypes.length === 1) {
        setOwnProperty(copy, "type", nonNullTypes[0]);
        setOwnProperty(copy, "nullable", true);
        continue;
      }
    }
    if (key === "prefixItems" || key === "propertyNames" || key === "$defs") {
      if (context.strict) {
        throw new TypeError(
          `Custom schema keyword "${key}" is not supported in strict target "openapi-3.0"`,
        );
      }
      continue;
    }
    setOwnProperty(copy, key, cloneCustomSchema(val, context));
  }

  if (numericExclusiveMin !== undefined) {
    const existingMin = typeof copy.minimum === "number" ? copy.minimum : undefined;
    if (existingMin === undefined || numericExclusiveMin >= existingMin) {
      setOwnProperty(copy, "minimum", numericExclusiveMin);
      setOwnProperty(copy, "exclusiveMinimum", true);
    }
  }
  if (numericExclusiveMax !== undefined) {
    const existingMax = typeof copy.maximum === "number" ? copy.maximum : undefined;
    if (existingMax === undefined || numericExclusiveMax <= existingMax) {
      setOwnProperty(copy, "maximum", numericExclusiveMax);
      setOwnProperty(copy, "exclusiveMaximum", true);
    }
  }
  return copy;
}

function convertLiterals(
  values: readonly LiteralValue[],
  context: ConversionContext,
): JsonSchemaObject {
  if (values.length === 1) {
    return convertSingleLiteral(values[0]!, context);
  }
  const hasNull = values.includes(null);
  const nonNull = values.filter((v): v is Exclude<LiteralValue, null> => v !== null);

  if (nonNull.length > 0) {
    const nonNullTypes = nonNull.map(jsonPrimitiveType);
    let unifiedType: string | null = nonNullTypes[0] ?? null;
    for (let i = 1; i < nonNullTypes.length; i++) {
      const t = nonNullTypes[i] ?? null;
      if (t === unifiedType) continue;
      if (
        (unifiedType === "integer" && t === "number") ||
        (unifiedType === "number" && t === "integer")
      ) {
        unifiedType = "number";
        continue;
      }
      unifiedType = null;
      break;
    }

    if (unifiedType !== null && unifiedType !== "null") {
      if (!hasNull) {
        return { type: unifiedType, enum: [...values] };
      }
      if (context.target === "openapi-3.0") {
        return { type: unifiedType, nullable: true, enum: [...values] };
      }
    }
  }

  if (context.target === "openapi-3.0" && hasNull) {
    return { anyOf: values.map((v) => convertSingleLiteral(v, context)) };
  }
  return { enum: [...values] };
}

function convertSingleLiteral(value: LiteralValue, context: ConversionContext): JsonSchemaObject {
  if (value === null) {
    return context.target === "openapi-3.0"
      ? { type: "string", nullable: true, enum: [null] }
      : { type: "null" };
  }
  const primitiveType = jsonPrimitiveType(value);
  if (context.target === "openapi-3.0") {
    return { ...(primitiveType ? { type: primitiveType } : {}), enum: [value] };
  }
  return { const: value };
}

function jsonPrimitiveType(value: LiteralValue): string | null {
  if (value === null) return "null";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isSafeInteger(value) ? "integer" : "number";
  }
  return null;
}
