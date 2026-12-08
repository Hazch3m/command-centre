import { kvGet } from "../../core/db";
import type { FitnessState } from "./currentFitness";

/** Where current fitness (spec v1.3) and your race flags are kept. */
export const FITNESS_KEY = "fitness.current.v1";
export const FLAGS_KEY = "race.flags.v1";
export const loadFitnessState = () => kvGet<FitnessState | null>(FITNESS_KEY, null);
/** Races you flagged (hilly, hot, windy, not all-out): id → why. */
export const loadRaceFlags = () => kvGet<Record<string, string>>(FLAGS_KEY, {});
