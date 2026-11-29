export function writeOwnField(target: object, key: string, value: unknown): void {
  if (key !== "__proto__" && !(key in target)) {
    (target as Record<string, unknown>)[key] = value;
    return;
  }
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype === Object.prototype || prototype === null) {
    return !Array.isArray(value);
  }
  return !Array.isArray(value) && isObjectPrototype(prototype);
}

export function isObjectPrototype(prototype: object): boolean {
  if (prototype === Object.prototype) return true;
  if (Reflect.getPrototypeOf(prototype) !== null) return false;

  // 跨上下文的内建 Object 经 Function.prototype 继承其所属上下文的 Object.prototype
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  if (typeof constructor !== "function") return false;
  const functionPrototype = Reflect.getPrototypeOf(constructor);
  return functionPrototype !== null && Reflect.getPrototypeOf(functionPrototype) === prototype;
}

/**
 * 递归深拷贝并冻结嵌套纯对象与数组（非纯对象实例保持原引用，惰性分配循环表），同时通过 writeOwnField 安全定义 ["__proto__"]
 */
export function cloneAndDeepFreeze<T>(value: T, seen?: WeakMap<object, unknown>): T {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (seen?.has(value)) {
    return seen.get(value) as T;
  }
  if (Array.isArray(value)) {
    const activeSeen = seen ?? new WeakMap<object, unknown>();
    const copy: unknown[] = [];
    activeSeen.set(value, copy);
    for (let i = 0; i < value.length; i++) {
      copy.push(cloneAndDeepFreeze(value[i], activeSeen));
    }
    return Object.freeze(copy) as T;
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    let activeSeen = seen;
    for (const key of Object.keys(value)) {
      const entry = value[key];
      if (typeof entry === "object" && entry !== null) {
        if (activeSeen === undefined) {
          activeSeen = new WeakMap<object, unknown>();
          activeSeen.set(value, copy);
        }
        writeOwnField(copy, key, cloneAndDeepFreeze(entry, activeSeen));
      } else {
        writeOwnField(copy, key, entry);
      }
    }
    if (seen !== undefined) seen.set(value, copy);
    return Object.freeze(copy) as T;
  }
  return value;
}

/**
 * 递归深拷贝并冻结无环纯数据结构（仅允许原始值、数组与纯对象；拒绝循环引用及 Date/Map/Set 等可变对象）
 */
export function freezeAcyclicPlainData<T>(value: T, ancestors?: Set<object>): T {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function") {
      throw new TypeError("Issue params may only contain primitives, arrays, and plain objects");
    }
    return value;
  }
  if (ancestors?.has(value)) {
    throw new TypeError("Issue params cannot contain circular references");
  }
  if (Array.isArray(value)) {
    const activeAncestors = ancestors ?? new Set<object>();
    activeAncestors.add(value);
    try {
      const copy: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        copy.push(freezeAcyclicPlainData(value[i], activeAncestors));
      }
      return Object.freeze(copy) as T;
    } finally {
      activeAncestors.delete(value);
    }
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    let activeAncestors = ancestors;
    try {
      for (const key of Object.keys(value)) {
        const entry = value[key];
        if (entry !== null && typeof entry === "object") {
          if (activeAncestors === undefined) {
            activeAncestors = new Set<object>();
            activeAncestors.add(value);
          }
          writeOwnField(copy, key, freezeAcyclicPlainData(entry, activeAncestors));
        } else if (typeof entry === "function") {
          throw new TypeError(
            "Issue params may only contain primitives, arrays, and plain objects",
          );
        } else {
          writeOwnField(copy, key, entry);
        }
      }
      return Object.freeze(copy) as T;
    } finally {
      activeAncestors?.delete(value);
    }
  }
  throw new TypeError("Issue params may only contain primitives, arrays, and plain objects");
}
