// System monitoring utilities for Telegram Claude bot
const { exec } = require('child_process');
const { promisify } = require('util');

const execAsync = promisify(exec);

class SystemMonitor {
  // Check disk usage
  static async checkDiskUsage(threshold = 80) {
    try {
      const { stdout } = await execAsync('df -h / | tail -1 | awk \'{print $5}\' | sed \'s/%//\'');
      const usage = parseInt(stdout.trim());
      return {
        usage: usage,
        isCritical: usage > threshold,
        message: `Disk usage is at ${usage}%`
      };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Check memory usage
  static async checkMemoryUsage(threshold = 85) {
    try {
      const { stdout } = await execAsync('free | grep Mem | awk \'{print int($3/$2 * 100.0)}\'');
      const usage = parseInt(stdout.trim());
      return {
        usage: usage,
        isCritical: usage > threshold,
        message: `Memory usage is at ${usage}%`
      };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Check CPU usage
  static async checkCpuUsage(threshold = 80) {
    try {
      // Get average CPU usage over 1 second
      const { stdout } = await execAsync('top -bn1 | grep "Cpu(s)" | awk \'{print int($2)}\'');
      const usage = parseInt(stdout.trim());
      return {
        usage: usage,
        isCritical: usage > threshold,
        message: `CPU usage is at ${usage}%`
      };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Check running services
  static async checkServiceStatus(serviceName) {
    try {
      const { stdout, stderr } = await execAsync(`systemctl is-active ${serviceName}`);
      const status = stdout.trim();
      return {
        service: serviceName,
        status: status,
        isRunning: status === 'active',
        message: `Service ${serviceName} is ${status}`
      };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Get system uptime
  static async getUptime() {
    try {
      const { stdout } = await execAsync('uptime -p');
      return { uptime: stdout.trim() };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Get system load average
  static async getLoadAverage() {
    try {
      const { stdout } = await execAsync('uptime');
      const loadMatch = stdout.match(/load average: ([\d\.]+), ([\d\.]+), ([\d\.]+)/);
      if (loadMatch) {
        return {
          load1: parseFloat(loadMatch[1]),
          load5: parseFloat(loadMatch[2]),
          load15: parseFloat(loadMatch[3])
        };
      }
      return { error: 'Could not parse load average' };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Get network statistics
  static async getNetworkStats() {
    try {
      const { stdout } = await execAsync('cat /proc/net/dev | grep -E "eth0|ens|wlan" | head -1');
      const parts = stdout.trim().split(/\s+/);
      if (parts.length >= 10) {
        return {
          interface: parts[0].replace(':', ''),
          rxBytes: parseInt(parts[1]),
          txBytes: parseInt(parts[9])
        };
      }
      return { error: 'Could not parse network stats' };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Comprehensive system check
  static async systemHealthCheck() {
    const checks = await Promise.allSettled([
      this.checkDiskUsage(),
      this.checkMemoryUsage(),
      this.checkCpuUsage(),
      this.getUptime(),
      this.getLoadAverage()
    ]);

    const results = {
      timestamp: new Date().toISOString(),
      checks: {}
    };

    const checkNames = ['disk', 'memory', 'cpu', 'uptime', 'load'];
    checks.forEach((check, index) => {
      if (check.status === 'fulfilled') {
        results.checks[checkNames[index]] = check.value;
      } else {
        results.checks[checkNames[index]] = { error: check.reason.message };
      }
    });

    return results;
  }
}

module.exports = SystemMonitor;
