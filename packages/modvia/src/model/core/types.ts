import type { Field } from "../../codec/core/namespace.ts";
import type {
  CodecOrField,
  FieldPresence,
  StandardCodec,
  StandardField,
} from "../../codec/core/types.ts";

export type FieldRecord = Readonly<Record<string, CodecOrField>>;

type EquivalentKeys<K extends PropertyKey> = K extends string
  ? K | (K extends `${infer N extends number}` ? N : never)
  : K extends number
    ? K | `${K}`
    : K;

export type MergeFields<Base extends FieldRecord, Extra extends FieldRecord> = Omit<
  Base,
  EquivalentKeys<keyof Extra> | symbol
> & {
  readonly [K in keyof Extra as K extends symbol ? never : K extends number ? `${K}` : K]: Extra[K];
};

export type OptionalizeField<C> =
  C extends StandardField<infer T, infer E, infer Source, infer _Presence>
    ? Field<T, E, Source, "optional">
    : C extends StandardCodec<infer T, infer E>
      ? Field<T, E, undefined, "optional">
      : never;

export type PartialFields<
  Fields extends FieldRecord,
  Keys extends PropertyKey = Exclude<keyof Fields, symbol>,
> = {
  readonly [K in keyof Fields as Exclude<K, symbol>]: K extends Keys
    ? OptionalizeField<Fields[K]>
    : Fields[K];
};

/** 排除函数与数组作为模型工厂返回类型（Model 编码端要求非数组对象） */
export type ValidFactoryOutput<Data, Next> = Next extends Data
  ? Next extends (...args: never[]) => unknown
    ? never
    : Next extends readonly unknown[]
      ? never
      : Next
  : never;

export type RequiredDiscriminatorEntry =
  | StandardCodec
  | StandardField<unknown, unknown, string | undefined, "required">;

/** 具备指定必填判别字段的标准模型分支契约，供 Model.union 编译期校验分支结构 */
export interface TaggedModelLike<
  Discriminator extends string,
  Out = Record<Discriminator, unknown>,
  DTO = unknown,
> extends StandardCodec<Out, DTO> {
  readonly fields: Readonly<Record<Discriminator, RequiredDiscriminatorEntry>>;
}

interface FieldMeta<
  Source extends string | undefined = string | undefined,
  Presence extends FieldPresence = FieldPresence,
> {
  readonly [Symbol.toStringTag]: "modvia.Field";
  readonly source: Source;
  readonly presence: Presence;
}

type SourceOf<C, Key extends PropertyKey> =
  C extends FieldMeta<infer Source, infer _P> ? (Source extends string ? Source : Key) : Key;

// 别名由运行时分支决定时，DTO 中的各个候选键均可能省略
type VariableKey<Key extends PropertyKey, All = Key> = Key extends unknown
  ? Record<never, never> extends Record<Key, unknown>
    ? true
    : [All] extends [Key]
      ? false
      : true
  : never;

type CanOmit<C, Key extends PropertyKey, Side> = "optional" extends Extract<
  C,
  FieldMeta
>["presence"]
  ? true
  : Side extends "dto"
    ? "defaulted" extends Extract<C, FieldMeta>["presence"]
      ? true
      : VariableKey<SourceOf<C, Key>>
    : false;

type ValueOf<C> =
  C extends StandardField<infer Value, infer _Encoded>
    ? Value
    : C extends StandardCodec<infer Value, infer _Encoded>
      ? Value
      : never;

// 动态别名推导为索引签名时，按具体键读取可能得到 undefined
type EncodedOf<C> =
  C extends StandardField<infer _Value, infer Encoded>
    ? Encoded
    : C extends StandardCodec<infer _Value, infer Encoded>
      ? Encoded
      : Extract<C, undefined>;

export type DataShape<Fields> = Fields extends unknown
  ? {
      readonly [
        K in keyof Fields as CanOmit<Fields[K], K, "data"> extends true ? never : Exclude<K, symbol>
      ]: ValueOf<Fields[K]>;
    } & {
      readonly [
        K in keyof Fields as CanOmit<Fields[K], K, "data"> extends true ? Exclude<K, symbol> : never
      ]?: ValueOf<Fields[K]> | undefined;
    }
  : never;

export type DTOShape<Fields> = Fields extends unknown
  ? {
      -readonly [
        K in keyof Fields as CanOmit<Fields[K], K, "dto"> extends true
          ? never
          : SourceOf<NonNullable<Fields[K]>, Exclude<K, symbol>>
      ]: EncodedOf<Fields[K]>;
    } & {
      -readonly [
        K in keyof Fields as CanOmit<Fields[K], K, "dto"> extends true
          ? SourceOf<NonNullable<Fields[K]>, Exclude<K, symbol>>
          : never
      ]?: EncodedOf<Fields[K]> | undefined;
    }
  : never;

export type SimplifyObject<T> = { [K in keyof T]: T[K] } & {};
