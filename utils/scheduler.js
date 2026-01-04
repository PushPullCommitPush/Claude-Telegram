// Simple scheduler for Telegram Claude bot notifications
class Scheduler {
  constructor() {
    this.jobs = [];
    this.running = false;
  }

  // Add a job to run at a specific interval
  addJob(name, intervalMs, taskFn, immediate = false) {
    const job = {
      name,
      intervalMs,
      taskFn,
      lastRun: null,
      nextRun: immediate ? Date.now() : Date.now() + intervalMs,
      timeoutId: null
    };
    
    this.jobs.push(job);
    
    if (this.running) {
      this.scheduleJob(job);
    }
    
    return job;
  }

  // Remove a job by name
  removeJob(name) {
    const index = this.jobs.findIndex(job => job.name === name);
    if (index !== -1) {
      const job = this.jobs[index];
      if (job.timeoutId) {
        clearTimeout(job.timeoutId);
      }
      this.jobs.splice(index, 1);
      return true;
    }
    return false;
  }

  // Schedule a single job
  scheduleJob(job) {
    const now = Date.now();
    const delay = Math.max(0, job.nextRun - now);
    
    job.timeoutId = setTimeout(async () => {
      try {
        await job.taskFn();
        job.lastRun = now;
      } catch (error) {
        console.error(`[Scheduler] Job ${job.name} failed:`, error.message);
      } finally {
        // Schedule next run
        job.nextRun = Date.now() + job.intervalMs;
        this.scheduleJob(job);
      }
    }, delay);
  }

  // Start the scheduler
  start() {
    if (this.running) return;
    
    this.running = true;
    this.jobs.forEach(job => this.scheduleJob(job));
  }

  // Stop the scheduler
  stop() {
    this.jobs.forEach(job => {
      if (job.timeoutId) {
        clearTimeout(job.timeoutId);
      }
    });
    
    this.jobs = [];
    this.running = false;
  }

  // List all scheduled jobs
  listJobs() {
    return this.jobs.map(job => ({
      name: job.name,
      interval: job.intervalMs,
      lastRun: job.lastRun,
      nextRun: job.nextRun,
      running: !!job.timeoutId
    }));
  }

  // Run a job immediately
  async runJob(name) {
    const job = this.jobs.find(j => j.name === name);
    if (job) {
      try {
        await job.taskFn();
        job.lastRun = Date.now();
        return true;
      } catch (error) {
        console.error(`[Scheduler] Job ${job.name} failed:`, error.message);
        return false;
      }
    }
    return false;
  }
}

module.exports = Scheduler;
