// apps/api/src/registry/registry-backup.service.ts
import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { RegistryService } from "./registry.service";

// A look every hour rather than one timer for a day: timers stand still while the machine sleeps,
// and two processes on one file that waited for the same moment would copy together.
const LOOK_EVERY_MS = 60 * 60 * 1000;

// The registry's daily copy (registry-backups.ts): right after the start when the newest one is a
// day old, then once a day while the app runs. The start does not wait for it; the quit does, and a
// copy takes well under a second.
@Injectable()
export class RegistryBackupService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running: Promise<void> = Promise.resolve();

  constructor(private registry: RegistryService) {}

  onApplicationBootstrap(): void {
    const { backups } = this.registry;
    if (!backups) return;
    const look = () => {
      this.running = this.running.then(() => backups.daily());
    };
    look();
    this.timer = setInterval(look, LOOK_EVERY_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
