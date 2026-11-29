/** A value JSON can hold. Amounts travel as decimal strings. */
export type Json =
  string | number | boolean | null | Json[] | { [key: string]: Json }
