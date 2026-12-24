import type { CaseResult } from '@gnosis-echo/core';
import { DEVICES, isDeviceName } from '@gnosis-echo/core/device';

/** 現在のテスト設定ではなく、保存された節の撮影端末を優先する。 */
export function resultScreen(result: Pick<CaseResult, 'device' | 'units'>, sourceNode: string) {
  const device = result.units?.find((unit) => unit.key === sourceNode)?.device ?? result.device;
  return isDeviceName(device) ? DEVICES[device].viewport : undefined;
}
