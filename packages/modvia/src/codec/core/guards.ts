import { isPrimitiveLiteral } from "../../shared/value.ts";
import { isFieldInstance } from "./field.ts";
import { isRegisteredCodec } from "./internals.ts";
import type { LiteralValue, StandardCodec } from "./types.ts";

/**
 * 定义期参数守卫：统一遵循「JS 类型不符抛 TypeError，类型正确但取值非法或为空冲突抛 RangeError」
 */

export function assertDescription(description: unknown): asserts description is string {
  if (typeof description !== "string") {
    throw new TypeError("Description must be a string");
  }
}

export function assertSource(source: unknown): asserts source is string {
  if (typeof source !== "string") {
    throw new TypeError("Field source must be a string");
  }
}

export function assertLiterals(
  values: readonly unknown[],
  caller = "or",
): asserts values is readonly LiteralValue[] {
  if (values.length === 0) {
    throw new RangeError(`${caller} requires at least one literal value`);
  }
  for (const value of values) {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new RangeError(`${caller} requires finite numbers (NaN and Infinity are not allowed)`);
    }
    if (!isPrimitiveLiteral(value)) {
      throw new TypeError(
        `${caller} only accepts string, finite number, boolean, or null literals`,
      );
    }
  }
}

export function assertFunction(
  value: unknown,
  message: string,
): asserts value is (...args: never[]) => unknown {
  if (typeof value !== "function") {
    throw new TypeError(message);
  }
}

/** 值级容器与组合子只接受标准值级 Codec，拒绝携带键绑定元数据的 Field 与裸对象 */
export function assertValueCodec(
  codec: unknown,
  caller: string,
): asserts codec is StandardCodec<unknown, unknown> {
  if (isFieldInstance(codec)) {
    throw new TypeError(
      `${caller} accepts a value Codec, not a Field with .alias() or .optional(); apply field modifiers on the outer container or pass field.codec`,
    );
  }
  if (!isRegisteredCodec(codec)) {
    throw new TypeError(`${caller} requires a standard Modvia Codec instance`);
  }
}
