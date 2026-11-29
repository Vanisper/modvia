import type { PrimitiveLiteral } from "../../shared/value.ts";
import type { BuiltinIssueCode } from "./issues.ts";

export type PathSegment = string | number;

/** 校验错误码：涵盖全部内置稳定错误码，同时允许自定义或生态桥接命名空间（如 `zod.*`） */
export type IssueCode = BuiltinIssueCode | (string & {});

/** 校验问题附带的只读结构化参数（仅含冻结原始值、冻结数组或冻结纯对象，供上层多语言文案插值） */
export type IssueParams = Readonly<Record<string, unknown>>;

export interface ValidationIssue {
  readonly path: readonly PathSegment[];
  readonly code: IssueCode;
  readonly message: string;
  /** 可选冻结参数表：不含与 code 语义重复的冗余字段，且不暴露可变对象 */
  readonly params?: IssueParams;
}

export type SafeResult<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly issues?: undefined;
    }
  | {
      readonly ok: false;
      readonly issues: readonly ValidationIssue[];
      readonly value?: undefined;
    };

export interface CodecIssueInput {
  readonly code: IssueCode;
  readonly message: string;
  readonly path?: readonly PathSegment[] | undefined;
  readonly params?: IssueParams | undefined;
}

export interface CodecContext {
  /** 立即中断当前规则并记录一条校验问题（用于深层辅助函数或 .check 中提前退出） */
  fail(code: IssueCode, message: string, params?: IssueParams): never;
  /** 记录一条校验问题并返回绑定于当次激活上下文的 Failed 标记（零抛错；可作为单步失败返回值，也可连续调用收集多错） */
  issue(detail: CodecIssueInput): Failed;
  /** 判定当前上下文中 context.run 或 context.issue 的返回值是否为失败标记 */
  failed(this: void, value: unknown): value is Failed;
}

declare const failedBrand: unique symbol;

/** context.run 与 context.issue 的不透明失败标记：仅能由当次激活上下文产生，必须经 context.failed 收窄后才能把结果当作业务值使用 */
export interface Failed {
  readonly [failedBrand]: true;
}

/** 携带当前实例只读冻结状态的编解码上下文 */
export interface StatefulCodecContext<S extends object> extends CodecContext {
  /** 当前编解码器实例的只读冻结状态 */
  readonly state: Readonly<S>;
}

/** 解码侧 handler 上下文：可在同一次运行与路径下解码子 Codec，失败时不中断 */
export interface DecodeContext<
  S extends object = Record<never, never>,
> extends StatefulCodecContext<S> {
  /** 以解码方向运行子 Codec，at 为相对路径段；失败返回 Failed 并已记录问题 */
  run<T>(child: StandardCodec<T, unknown>, input: unknown, at?: PathSegment): T | Failed;
}

/** 编码侧 handler 上下文：可在同一次运行与路径下编码子 Codec，失败时不中断 */
export interface EncodeContext<
  S extends object = Record<never, never>,
> extends StatefulCodecContext<S> {
  /** 以编码方向运行子 Codec，at 为相对路径段；失败返回 Failed 并已记录问题 */
  run<E>(child: StandardCodec<unknown, E>, input: unknown, at?: PathSegment): E | Failed;
}

export declare const brandSymbol: unique symbol;

export interface Brand<Name extends string | symbol> {
  readonly [brandSymbol]: { readonly [K in Name]: true };
}

type NonNullishValue = string | number | boolean | bigint | symbol | object;

/** 拦截未传品牌名、空字符串品牌名或退化为宽泛 string / symbol 的品牌类型实参 */
export type InvalidBrandName<Name extends string | symbol> = [Name] extends [never]
  ? true
  : "" extends Name
    ? true
    : string extends Name
      ? true
      : symbol extends Name
        ? true
        : false;

/** 附加编译期名义品牌标签的业务类型：支持多层品牌叠加，并保留联合类型中的 null / undefined 分支 */
export type Branded<T, Name extends string | symbol> = [unknown] extends [T]
  ? (NonNullishValue & Brand<Name>) | null | undefined
  : T extends null | undefined
    ? T
    : T & Brand<Name>;

/** Standard Schema v1 互操作接口，零运行时依赖对接表单与全栈框架 */
export interface StandardSchemaV1<out Input = unknown, out Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}

export declare namespace StandardSchemaV1 {
  export interface Props<out Input = unknown, out Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (this: void, value: unknown) => Result<Output> | Promise<Result<Output>>;
    readonly types?: Types<Input, Output> | undefined;
  }

  export interface Types<out Input = unknown, out Output = Input> {
    readonly input: Input;
    readonly output: Output;
  }

  export type Result<Output> = SuccessResult<Output> | FailureResult;

  export interface SuccessResult<Output> {
    readonly value: Output;
    readonly issues?: undefined;
  }

  export interface FailureResult {
    readonly issues: ReadonlyArray<Issue>;
    readonly value?: undefined;
  }

  export interface Issue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | PathSegmentObject> | undefined;
  }

  export interface PathSegmentObject {
    readonly key: PropertyKey;
  }
}

export type FieldPresence = "required" | "optional" | "defaulted";

/** literal() 与 .or() 允许的有限原始标量字面量（有限数值且 -0 归一为 0，不含 undefined / NaN / ±Infinity） */
export type LiteralValue = PrimitiveLiteral;

type DefaultPrimitive = string | number | bigint | boolean | symbol | null | undefined;

/** 不可变原始值可直接作为默认值传入，对象/数组等引用值须通过工厂函数 () => T 提供以防实例间共享引用 */
export type DefaultProvider<T> =
  | ([unknown] extends [T] ? DefaultPrimitive : Extract<T, DefaultPrimitive>)
  | (() => T);

/**
 * 协变的标准 Modvia Codec 协议：仅含面向未知输入的协变执行与反射成员，可接收任意具体 Codec、WithCodecTrait 或 Model
 *
 * @description 供 CodecDescriptor、容器泛型约束、Codec.extendStandard 与外部适配包（如 @modvia/json-schema）协变引用任意标准 Codec
 */
export interface StandardCodec<out T = unknown, out Encoded = T> extends StandardSchemaV1<
  Encoded,
  T
> {
  readonly [Symbol.toStringTag]: "modvia.Codec";
  /** 面向未知外部输入校验并解析为业务值 */
  readonly parse: (this: void, input: unknown) => T;
  /** 面向未知外部输入安全解析并返回判别结果，不抛出校验异常 */
  readonly safeParse: (this: void, input: unknown) => SafeResult<T>;
  /** 面向未知候选输入（如表单草稿）校验并输出为外部表示 */
  readonly dump: (this: void, input: unknown) => Encoded;
  /** 面向未知候选输入安全输出为外部表示，不抛出校验异常 */
  readonly safeDump: (this: void, input: unknown) => SafeResult<Encoded>;
}

/** 协变的对象属性槽位只读协议：供 Model 字段表、Codec.inspect 与 CodecDescriptor 引用任意具体 Field */
export interface StandardField<
  out T = unknown,
  out Encoded = T,
  out Source extends string | undefined = string | undefined,
  out Presence extends FieldPresence = FieldPresence,
> {
  readonly [Symbol.toStringTag]: "modvia.Field";
  /** 剥离对象槽位元数据后的底层值级 Codec */
  readonly codec: StandardCodec<T, Encoded>;
  /** 外部字段别名，未指定时沿用模型属性名 */
  readonly source: Source;
  /** 父对象在编解码时是否允许省略此键 */
  readonly presence: Presence;
  /** 当前对象属性槽位专属的静态文档说明文本（未声明时为 undefined） */
  readonly description: string | undefined;
  /** 父对象解码缺键时的业务默认值提供器（仅 presence 为 "defaulted" 时存在） */
  readonly fallback: (() => T) | undefined;
}

/** 可作为对象模型字段或供反射/Schema 导出读取的统一协变联合输入 */
export type CodecOrField<T = unknown, Encoded = unknown> =
  | StandardCodec<T, Encoded>
  | StandardField<T, Encoded>;

export type InferValue<C> =
  C extends StandardCodec<infer Value, infer _Encoded>
    ? Value
    : C extends StandardField<infer Value, infer _Encoded>
      ? Value
      : never;

export type InferEncoded<C> =
  C extends StandardCodec<infer _Value, infer Encoded>
    ? Encoded
    : C extends StandardField<infer _Value, infer Encoded>
      ? Encoded
      : never;

type WithDescription<T> = T & { readonly description?: string | undefined };

/** 精化步骤：refine 携带稳定错误码，check 与 normalize 为不透明回调 */
export type CodecRefinement =
  | { readonly kind: "refine"; readonly code: IssueCode }
  | { readonly kind: "check" }
  | { readonly kind: "normalize" };

/** 内置字符串语义格式标识（不耦合特定 Schema 方言，由独立导出包映射到目标规范） */
export type StringFormat = "uuid" | "email" | "uri" | "ipv4" | "ipv6" | "date" | "time";

/** 只读编解码结构描述符，与执行内核完全解耦，零运行时校验开销 */
export type CodecDescriptor =
  | WithDescription<{
      readonly kind: "string";
      readonly trim?: boolean | undefined;
      readonly lowercase?: boolean | undefined;
      readonly minLength?: number | undefined;
      readonly maxLength?: number | undefined;
      readonly pattern?: string | undefined;
      readonly patternFlags?: string | undefined;
      readonly format?: StringFormat | undefined;
      readonly protocols?: readonly string[] | undefined;
    }>
  | WithDescription<{
      readonly kind: "number" | "integer";
      readonly min?: number | undefined;
      readonly max?: number | undefined;
      readonly exclusiveMin?: number | undefined;
      readonly exclusiveMax?: number | undefined;
    }>
  | WithDescription<{
      readonly kind: "bigint";
      readonly min?: bigint | undefined;
      readonly max?: bigint | undefined;
      readonly exclusiveMin?: bigint | undefined;
      readonly exclusiveMax?: bigint | undefined;
    }>
  | WithDescription<{
      readonly kind: "numericString";
      readonly numericKind: "integer" | "number" | "bigint";
    }>
  | WithDescription<{ readonly kind: "boolean" }>
  | WithDescription<{
      readonly kind: "booleanString";
      readonly truthy: readonly string[];
      readonly falsy: readonly string[];
      readonly caseSensitive: boolean;
    }>
  | WithDescription<{ readonly kind: "unknown" }>
  | WithDescription<{ readonly kind: "literal"; readonly values: readonly LiteralValue[] }>
  | WithDescription<{ readonly kind: "datetime" }>
  | WithDescription<{ readonly kind: "json" }>
  | WithDescription<{
      readonly kind: "array";
      readonly item: StandardCodec;
      readonly minLength?: number | undefined;
      readonly maxLength?: number | undefined;
    }>
  | WithDescription<{
      readonly kind: "tuple";
      readonly items: readonly StandardCodec[];
    }>
  | WithDescription<{
      readonly kind: "record";
      readonly key?: StandardCodec<string, string> | undefined;
      readonly value: StandardCodec;
    }>
  | WithDescription<{
      readonly kind: "or";
      readonly base: StandardCodec;
      readonly literals: readonly LiteralValue[];
    }>
  | WithDescription<{
      readonly kind: "union";
      readonly branches: readonly StandardCodec[];
    }>
  | WithDescription<{
      readonly kind: "taggedUnion";
      readonly discriminator: string;
      readonly externalKey: string;
      readonly branches: readonly StandardCodec[];
    }>
  | WithDescription<{
      readonly kind: "model";
      readonly fields: Readonly<Record<string, CodecOrField>>;
      readonly strict: boolean;
    }>
  | WithDescription<{
      readonly kind: "refined";
      /** 被精化的内层 Codec（相邻精化层自动扁平合并，inner 恒为非精化节点） */
      readonly inner: StandardCodec;
      /** 由内向外依次叠加的精化步骤，供结构反射得知运行时约束比内层结构更严格 */
      readonly refinements: readonly CodecRefinement[];
    }>
  | WithDescription<{
      readonly kind: "pipe";
      readonly first: StandardCodec;
      readonly second: StandardCodec;
    }>
  | WithDescription<{
      readonly kind: "lazy";
      readonly resolve: () => StandardCodec;
    }>
  | WithDescription<{
      readonly kind: "custom";
      readonly format?: string | undefined;
      /** 外部编码端（DTO / Encoded）对应的 JSON Schema 描述片段 */
      readonly encodedSchema?: Readonly<Record<string, unknown>> | undefined;
      /** 内部业务端（Data / T）对应的 JSON Schema 描述片段 */
      readonly decodedSchema?: Readonly<Record<string, unknown>> | undefined;
    }>;

/** 状态增量更新表达：可直接返回局部属性补丁，或返回基于冻结旧状态计算局部补丁的函数 */
export type StatePatch<S extends object> =
  | Partial<Readonly<S>>
  | ((this: void, prev: Readonly<S>) => Partial<Readonly<S>>);

/** 自定义链式方法定义表：参数直接对应公开方法签名，返回局部状态补丁或状态演进函数 */
export type CodecMethodBuilders<S extends object> = Readonly<
  Record<string, (this: void, ...args: never[]) => StatePatch<S>>
>;

/** 脱离具体内部状态类型的自有链式方法签名特征表（只含保持 T 与 Encoded 不变的值域方法） */
export type CodecTrait = object;
