// SSH 执行服务器 - 使用 ssh2 库实现
// 部署方式：Vercel、Railway、Render、或自己的 VPS
// 不依赖 sshpass 等系统命令，纯 Node.js 实现

const express = require('express');
const cors = require('cors');
const { Client } = require('ssh2');

const app = express();

// 中间件
app.use(cors());
app.use(express.json());

// 简单的内存限流（生产环境建议使用 Redis）
const requestCounts = new Map();
const RATE_LIMIT = 10; // 每分钟最多 10 次请求
const RATE_WINDOW = 60 * 1000; // 1 分钟

function checkRateLimit(clientId) {
  const now = Date.now();
  const clientData = requestCounts.get(clientId);
  
  if (!clientData || now - clientData.windowStart > RATE_WINDOW) {
    requestCounts.set(clientId, { count: 1, windowStart: now });
    return true;
  }
  
  if (clientData.count >= RATE_LIMIT) {
    return false;
  }
  
  clientData.count++;
  return true;
}

/**
 * 执行 SSH 命令
 * @param {string} host - 主机地址
 * @param {number} port - 端口
 * @param {string} username - 用户名
 * @param {string} password - 密码（可选）
 * @param {string} privateKey - 私钥（可选）
 * @param {string} command - 要执行的命令
 * @param {number} timeout - 超时时间（毫秒）
 * @returns {Promise<{output: string, exitCode: number}>}
 */
function executeSSHCommand(host, port, username, password, privateKey, command, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let output = '';
    let errorOutput = '';
    let settled = false;
    
    // 超时处理
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        conn.end();
        reject(new Error(`命令执行超时（${timeout}ms）`));
      }
    }, timeout);

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            conn.end();
            reject(new Error(`SSH 连接错误: ${err.message}`));
          }
          return;
        }

        stream.on('close', (code, signal) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            conn.end();
            const finalOutput = output || errorOutput || '命令执行完成';
            resolve({ output: finalOutput.trim(), exitCode: code || 0 });
          }
        });

        stream.on('data', (data) => {
          output += data.toString();
        });

        stream.stderr.on('data', (data) => {
          errorOutput += data.toString();
        });
      });
    });

    conn.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`SSH 连接失败: ${err.message}`));
      }
    });

    // 构建连接配置
    const connectConfig = {
      host,
      port: port || 22,
      username,
      readyTimeout: timeout,
      // 跳过主机密钥检查（仅用于测试环境）
      hostVerifier: () => true,
    };

    // 添加认证信息
    if (privateKey) {
      connectConfig.privateKey = privateKey;
      // 如果私钥有密码
      if (privateKeyPassphrase) {
        connectConfig.passphrase = privateKeyPassphrase;
      }
    } else if (password) {
      connectConfig.password = password;
    } else {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('未提供认证方式（password 或 privateKey）'));
      }
      return;
    }

    try {
      conn.connect(connectConfig);
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`连接配置错误: ${err.message}`));
      }
    }
  });
}

// 健康检查
app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'SSH 执行服务运行中', version: '1.1.0' });
});

// SSH 执行接口
app.post('/ssh_execute', async (req, res) => {
  try {
    // 简单的 API Key 验证
    const apiKey = req.headers['x-api-key'];
    const validApiKey = process.env.SSH_API_KEY || 'ssh-secret-2024-abc123';
    
    if (apiKey !== validApiKey) {
      return res.status(401).json({ error: '无效的 API Key' });
    }

    // 限流检查
    const clientId = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    if (!checkRateLimit(clientId)) {
      return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
    }

    const { host, port, username, password, privateKey, command, timeout } = req.body;

    // 参数验证
    if (!host || !username) {
      return res.status(400).json({ error: '缺少必要参数: host, username' });
    }

    if (!password && !privateKey) {
      return res.status(400).json({ error: '缺少认证信息: password 或 privateKey' });
    }

    if (!command) {
      return res.status(400).json({ error: '缺少参数: command' });
    }

    // 执行 SSH 命令
    const result = await executeSSHCommand(
      host,
      port || 22,
      username,
      password,
      privateKey,
      command,
      timeout || 30000
    );

    res.json({
      success: true,
      output: result.output,
      exitCode: result.exitCode,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('SSH 执行错误:', error);
    res.status(500).json({ 
      error: error.message || '执行失败',
      timestamp: new Date().toISOString(),
    });
  }
});

// 错误处理
app.use((err, req, res, next) => {
  console.error('服务器错误:', err);
  res.status(500).json({ error: '服务器内部错误' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`SSH 执行服务器运行在端口 ${PORT}`);
  console.log(`健康检查: http://localhost:${PORT}/`);
  console.log(`SSH 接口: POST http://localhost:${PORT}/ssh_execute`);
});

module.exports = app;
