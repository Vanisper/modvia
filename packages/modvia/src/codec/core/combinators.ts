import { createCodec, type CodecImpl } from "./codec.ts";
import { assertValueCodec } from "./guards.ts";
import { kernelOf } from "./internals.ts";
import { lazyKernel, unionKernel } from "./kernel.ts";
import type { Codec, WithCodecTrait } from "./namespace.ts";
import type { CodecTrait, InferEncoded, InferValue, StandardCodec } from "./types.ts";

/**
 * 将上游 Codec 接入下游带自有方法 Codec 的上游槽，保留下游全部值域方法
 *
 * @description 中间桥接类型 Mid 严格双端对齐；解码按 first → second 正向执行，编码按 second → first 逆向执行
 */
export function pipe<Mid, Encoded, Out, Trait extends CodecTrait>(
  first: Codec<Mid, Encoded>,
  second: WithCodecTrait<Out, NoInfer<Mid>, Trait, object>,
): WithCodecTrait<Out, Encoded, Trait>;
/**
 * 将两个值级 Codec 首尾串联为双向管道
 *
 * @description 中间桥接类型 Mid 严格双端对齐；解码按 first → second 正向执行，编码按 second → first 逆向执行
 */
export function pipe<Mid, Encoded, Out>(
  first: Codec<Mid, Encoded>,
  second: Codec<Out, NoInfer<Mid>>,
): Codec<Out, Encoded>;
export function pipe(
  first: StandardCodec<unknown, unknown>,
  second: StandardCodec<unknown, unknown>,
): Codec<unknown, unknown> {
  assertValueCodec(first, "pipe");
  return (first as unknown as CodecImpl).pipe(second) as unknown as Codec<unknown, unknown>;
}

/** 惰性求值引用的 Codec，用于声明自引用递归结构 */
export function lazy<T, Encoded = T>(getter: () => StandardCodec<T, Encoded>): Codec<T, Encoded> {
  if (typeof getter !== "function") {
    throw new TypeError("lazy requires a function returning a Codec");
  }
  let target: StandardCodec<T, Encoded> | undefined;
  const resolve = (): StandardCodec<T, Encoded> => {
    if (target === undefined) {
      const resolved = getter();
      assertValueCodec(resolved, "lazy");
      target = resolved;
    }
    return target;
  };
  return createCodec(
    lazyKernel(() => kernelOf(resolve())),
    { kind: "lazy", resolve: resolve as () => StandardCodec },
  );
}

/**
 * 按从左到右顺序联合多个值级 Codec，返回首个成功分支的结果
 *
 * @description 编解码均按声明顺序依次尝试；全部失败时报 union.no_match
 */
export function unionOf<
  const Branches extends readonly [StandardCodec, StandardCodec, ...StandardCodec[]],
>(...branches: Branches): Codec<InferValue<Branches[number]>, InferEncoded<Branches[number]>> {
  if (branches.length < 2) {
    throw new RangeError("union requires at least two codecs");
  }
  for (const branch of branches) {
    assertValueCodec(branch, "union");
  }
  const frozenBranches = Object.freeze([...branches]);
  return createCodec(unionKernel(frozenBranches.map((branch) => kernelOf(branch))), {
    kind: "union",
    branches: frozenBranches,
  }) as unknown as Codec<InferValue<Branches[number]>, InferEncoded<Branches[number]>>;
}
