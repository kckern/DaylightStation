import { writeTextFileAsync } from '#system/utils/FileIO.mjs';

export function writeRolloverProfile(file, body) {
  return writeTextFileAsync(file, body);
}
