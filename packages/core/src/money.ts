declare const koboBrand: unique symbol;

export type Kobo = number & {
  readonly [koboBrand]: "Kobo";
};

export class KoboError extends Error {
  constructor(message: string) {
    super(message);

    this.name = "KoboError";
  }
}

export function assertKobo(value: number): Kobo {
  if (
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new KoboError(
      "Kobo must be a non-negative safe integer."
    );
  }

  return value as Kobo;
}

export function addKobo(
  a: Kobo,
  b: Kobo
): Kobo {
  const validA = assertKobo(a);
  const validB = assertKobo(b);

  const result = validA + validB;

  if (!Number.isSafeInteger(result)) {
    throw new KoboError(
      "Kobo addition exceeds the safe integer range."
    );
  }

  return assertKobo(result);
}

export function subKobo(
  a: Kobo,
  b: Kobo
): Kobo {
  const validA = assertKobo(a);
  const validB = assertKobo(b);

  const result = validA - validB;

  if (
    !Number.isSafeInteger(result) ||
    result < 0
  ) {
    throw new KoboError(
      "Kobo subtraction cannot produce a negative or unsafe result."
    );
  }

  return assertKobo(result);
}