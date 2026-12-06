import { spawnSync } from "node:child_process";

export const python = [process.env.ARM_TEST_PYTHON, "python3", "python"].find(
  (candidate) =>
    candidate &&
    spawnSync(candidate, ["--version"], { windowsHide: true }).status === 0,
);
