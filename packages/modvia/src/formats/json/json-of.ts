import type { CodecImpl } from "../../codec/core/codec.ts";
import { assertValueCodec } from "../../codec/core/guards.ts";
import type { Codec, WithCodecTrait } from "../../codec/core/namespace.ts";
import type { CodecTrait, StandardCodec } from "../../codec/core/types.ts";
import { jsonString, type JsonValue } from "./json-string.ts";

type NonJsonScalar = bigint | symbol | ((...args: never[]) => unknown);
type NonJsonBuiltinObject =
  | Date
  | RegExp
  | Error
  | Map<unknown, unknown>
  | Set<unknown>
  | WeakMap<object, unknown>
  | WeakSet<object>
  | Promise<unknown>
  | ArrayBuffer
  | SharedArrayBuffer
  | DataView;

type IsExactJsonValue<T> = [T] extends [JsonValue]
  ? [JsonValue] extends [T]
    ? true
    : false
  : false;

type IsOptionalObjectKey<T, K extends keyof T> = string extends K
  ? false
  : number extends K
    ? false
    : symbol extends K
      ? false
      : Record<never, never> extends Pick<T, K>
        ? true
        : false;

/** 校验目标外部编码类型是否可表示为纯 JSON（兼容无索引签名的 interface、定长元组、JsonValue 与可选属性，拒绝 unknown、非 JSON 原语与必填 undefined） */
export type JsonCompatible<T> = 0 extends 1 & T
  ? T
  : [unknown] extends [T]
    ? never
    : [T] extends [never]
      ? never
      : IsExactJsonValue<T> extends true
        ? T
        : T extends NonJsonScalar | undefined
          ? never
          : T extends string | number | boolean | null
            ? T
            : T extends NonJsonBuiltinObject
              ? never
              : T extends readonly (infer Item)[]
                ? number extends T["length"]
                  ? readonly JsonCompatible<Item>[]
                  : { readonly [K in keyof T]: JsonCompatible<T[K]> }
                : T extends object
                  ? {
                      readonly [K in keyof T]: IsOptionalObjectKey<T, K> extends true
                        ? [Exclude<T[K], undefined>] extends [never]
                          ? never
                          : JsonCompatible<Exclude<T[K], undefined>> | Extract<T[K], undefined>
                        : JsonCompatible<T[K]>;
                    }
                  : Record<string, never> extends T
                    ? T extends Record<string, never>
                      ? T
                      : never
                    : never;

/** 将带自有链式方法特征的 Codec 包装为「JSON 文本 ↔ 业务值 T」双向 Codec，保留全部自有方法 */
export function jsonOf<T, Encoded, Trait extends CodecTrait>(
  codec: WithCodecTrait<T, Encoded, Trait, object> &
    StandardCodec<T, Encoded & JsonCompatible<NoInfer<Encoded>>>,
): WithCodecTrait<T, string, Trait>;
/** 将目标值级 Codec 或领域 Model 包装为「JSON 文本 ↔ 业务值 T」的一体化双向 Codec */
export function jsonOf<T, Encoded>(
  codec: Codec<T, Encoded> & StandardCodec<T, Encoded & JsonCompatible<NoInfer<Encoded>>>,
): Codec<T, string>;
export function jsonOf<T, Encoded>(codec: StandardCodec<T, Encoded>): Codec<T, string> {
  assertValueCodec(codec, "jsonOf");
  return (jsonString() as unknown as CodecImpl).pipe(codec) as unknown as Codec<T, string>;
}
