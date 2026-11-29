import { extendStandard } from "./codec.ts";
import { lazy, pipe, unionOf } from "./combinators.ts";
import { defineCodec } from "./define.ts";
import { inspectCodec } from "./descriptor.ts";
import { isField } from "./field.ts";
import type {
  Branded,
  CodecContext,
  CodecTrait,
  DefaultProvider,
  FieldPresence,
  InvalidBrandName,
  IssueCode,
  IssueParams,
  LiteralValue,
  SafeResult,
  StandardCodec,
  StandardField,
} from "./types.ts";

/**
 * 标准双向值编解码器：在协变 StandardCodec 之上以函数属性锁死 T 与 Encoded 的双端不变性（Invariance）
 *
 * @description 执行方法（decode / encode / parse / dump 及其 safe 变体）可解构独立调用；构建方法位于原型并约束接收者 this
 */
export interface Codec<T, Encoded = T> extends StandardCodec<T, Encoded> {
  /** 按已知外部契约类型校验并解码为业务值 */
  readonly decode: (this: void, input: Encoded) => T;
  /** 按已知业务类型校验并编码为外部表示 */
  readonly encode: (this: void, value: T) => Encoded;
  /** 按已知外部契约类型校验解码并返回判别结果，不抛出校验异常 */
  readonly safeDecode: (this: void, input: Encoded) => SafeResult<T>;
  /** 按已知业务类型校验编码并返回判别结果，不抛出校验异常 */
  readonly safeEncode: (this: void, value: T) => SafeResult<Encoded>;
  /**
   * 对业务值附加过程式对称检查，支持通过 context.issue 收集多条错误与子路径
   *
   * @description 基础 Codec 通过并规范化后执行；对模型调用时，解码阶段自动沿嵌套模型描述符递归将声明字段路径翻译为外部键名
   */
  check(this: StandardCodec, rule: (value: T, context: CodecContext) => void): Codec<T, Encoded>;
  /** 用类型守卫谓词在两端对称校验业务值，并将业务端静态类型收窄为子类型 Narrowed */
  refine<Narrowed extends T>(
    this: StandardCodec,
    predicate: (value: T) => value is Narrowed,
    code: IssueCode,
    message: string,
    params?: IssueParams,
  ): Codec<Narrowed, Encoded>;
  /** 用布尔谓词在解码与编码两端对称校验规范化后的业务值，强制指定稳定错误码 */
  refine(
    this: StandardCodec,
    predicate: (value: T) => boolean,
    code: IssueCode,
    message: string,
    params?: IssueParams,
  ): Codec<T, Encoded>;
  /**
   * 对业务值执行同类型幂等规范化清洗，解码与编码两端共同维持规范形态
   *
   * @description 编码端先完成规范化再执行后续精化/检查守卫与写出，确保满足三段式双向收敛律
   */
  normalize(this: StandardCodec, fn: (value: T) => T): Codec<T, Encoded>;
  /** 为解码出的业务值附加编译期名义品牌标签，编码端保持原外部类型且运行时零额外包装 */
  brand<const Name extends string | symbol = never>(
    this: StandardCodec,
    ..._guard: InvalidBrandName<Name> extends true ? [brandNameRequired: never] : []
  ): Codec<Branded<T, Name>, Encoded>;
  /** 为当前 Codec 附加静态文档说明文本 */
  describe(this: StandardCodec, description: string): Codec<T, Encoded>;
  /**
   * 将当前 Codec 接入下游带自有方法的 Codec 上游，保留下游全部值域方法并重绑外部类型
   *
   * @description 中间桥接类型 T 严格双端对齐；解码按「当前 → next」顺序执行，编码按「next → 当前」逆序执行
   */
  pipe<Next, Trait extends CodecTrait>(
    this: StandardCodec,
    next: WithCodecTrait<Next, NoInfer<T>, Trait, object>,
  ): WithCodecTrait<Next, Encoded, Trait>;
  /**
   * 将当前 Codec 与下游 Codec 串联为双向管道
   *
   * @description 中间桥接类型 T 严格双端对齐；解码按「当前 → next」顺序执行，编码按「next → 当前」逆序执行
   */
  pipe<Next>(this: StandardCodec, next: Codec<Next, NoInfer<T>>): Codec<Next, Encoded>;
  /**
   * 将一个或多个有限标量字面量作为哨兵值加入双向取值范围
   *
   * @description 编解码均先按 Object.is（-0 归一为 0）优先匹配字面量，命中时原样返回
   */
  or<const Literals extends readonly [LiteralValue, ...LiteralValue[]]>(
    this: StandardCodec,
    ...values: Literals
  ): Codec<T | Literals[number], Encoded | Literals[number]>;
  /** 允许值为 null，等价于 .or(null) */
  nullable(this: StandardCodec): Codec<T | null, Encoded | null>;
  /** 指定作为对象字段时的外部键别名，跃迁为必填字段描述符 */
  alias<NextSource extends string>(
    this: StandardCodec,
    source: NextSource,
  ): Field<T, Encoded, NextSource, "required">;
  /** 允许父对象省略此键或传入 undefined，跃迁为可选字段描述符 */
  optional(this: StandardCodec): Field<T, Encoded, undefined, "optional">;
  /** 指定父对象解码缺键或值为 undefined 时的业务默认值，跃迁为带默认值的字段描述符（DTO 可选，模型必填） */
  default(
    this: StandardCodec,
    provider: DefaultProvider<T>,
  ): Field<T, Encoded, undefined, "defaulted">;
}

/** 标准双向值编解码器元操作命名空间（与 Codec 接口原地声明合并） */
export const Codec = Object.freeze({
  define: defineCodec,
  inspect: inspectCodec,
  pipe,
  lazy,
  union: unionOf,
  extendStandard,
});

/** 绑定了外部键别名、缺省规则与属性说明的对象槽位描述符（非独立值级 Codec，底层值规则通过 .codec 读取） */
export interface Field<
  T,
  Encoded = T,
  Source extends string | undefined = undefined,
  Presence extends FieldPresence = "required",
> extends StandardField<T, Encoded, Source, Presence> {
  readonly [Symbol.toStringTag]: "modvia.Field";
  /** 剥离对象槽位元数据后的纯值级 Codec */
  readonly codec: Codec<T, Encoded>;
  /** 改绑父对象读写此字段时使用的外部键别名 */
  alias<NextSource extends string>(
    this: StandardField,
    source: NextSource,
  ): Field<T, Encoded, NextSource, Presence>;
  /** 允许父对象省略此键或传入 undefined，非 undefined 值仍执行底层值规则 */
  optional(this: StandardField): Field<T, Encoded, Source, "optional">;
  /** 将字段恢复为父对象必填键 */
  required(this: StandardField): Field<T, Encoded, Source, "required">;
  /** 指定父对象解码缺键或值为 undefined 时的业务默认值（经底层 Codec 规范化与守卫校验） */
  default(
    this: StandardField,
    provider: DefaultProvider<T>,
  ): Field<T, Encoded, Source, "defaulted">;
  /** 在保留字段外部名、缺省性与属性说明的前提下，向值规则追加哨兵字面量 */
  or<const Literals extends readonly [LiteralValue, ...LiteralValue[]]>(
    this: StandardField,
    ...values: Literals
  ): Field<T | Literals[number], Encoded | Literals[number], Source, Presence>;
  /** 允许字段值为 null，同时保留外部名、缺省性与属性说明 */
  nullable(this: StandardField): Field<T | null, Encoded | null, Source, Presence>;
  /** 为当前对象属性槽位设置静态文档说明文本（不克隆底层 codec） */
  describe(this: StandardField, description: string): Field<T, Encoded, Source, Presence>;
}

/** 对象属性槽位描述符工具命名空间（与 Field 接口原地声明合并） */
export const Field = Object.freeze({
  is: isField,
});

/** Codec 核心保留成员键集合（含 Object.prototype 固有属性），自定义链式方法禁止覆盖 */
export type ReservedCodecKey =
  | keyof Codec<unknown, unknown>
  | "toString"
  | "toLocaleString"
  | "valueOf"
  | "hasOwnProperty"
  | "isPrototypeOf"
  | "propertyIsEnumerable"
  | "__proto__"
  | "constructor";

/** 编译期拦截与 Codec 保留成员同名的自定义方法键及一切 Symbol 键 */
export type DisallowReservedCodecKeys<M> = {
  readonly [K in keyof M]: K extends symbol ? never : K extends ReservedCodecKey ? never : unknown;
};

/** 将方法特征表绑定为返回同族同类型实例的链式方法集合；Root 为仅根实例（无上游）才携带的派生方法 */
export type BoundCodecTrait<T, Encoded, Trait extends CodecTrait, Root extends object> = {
  readonly [K in keyof Trait]: Trait[K] extends (...args: infer Args) => unknown
    ? (this: StandardCodec, ...args: Args) => WithCodecTrait<T, Encoded, Trait, Root>
    : never;
};

export declare const codecTraitSymbol: unique symbol;

export interface TraitCodecBase<
  T,
  Encoded,
  Trait extends CodecTrait,
  Root extends object = Record<never, never>,
> extends Codec<T, Encoded> {
  readonly [codecTraitSymbol]?: Trait | undefined;
  /** 为当前 Codec 附加静态文档说明文本（同阶派生，完整保留当前实例的全部自有方法） */
  describe(this: StandardCodec, description: string): WithCodecTrait<T, Encoded, Trait, Root>;
}

/**
 * 附着自有链式方法特征的标准双向编解码器
 *
 * @description Trait 方法只约束值域、保持 T 与 Encoded 不变，因此经 .pipe() 接入上游后仍完整保留；
 * Root 为根实例专属的派生方法（如 .fromString()），接入上游后不再提供
 */
export type WithCodecTrait<
  T,
  Encoded,
  Trait extends CodecTrait,
  Root extends object = Record<never, never>,
> = TraitCodecBase<T, Encoded, Trait, Root> &
  BoundCodecTrait<T, Encoded, NoInfer<Trait>, Root> &
  Root;
