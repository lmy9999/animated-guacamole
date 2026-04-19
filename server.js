// SSH 执行服务器 - 使用 ssh2 库实现
// 部署方式：Vercel、Railway、Render、或自己的 VPS
// 不依赖 sshpass 等系统命令，纯 Node.js 实现

const express = require('express');
const cors = require('cors');
const net = require('net');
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
    
    console.log(`[SSH] 开始连接: ${username}@${host}:${port || 22}`);
    
    // 超时处理
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { conn.end(); } catch (e) { /* ignore */ }
        console.log(`[SSH] 连接超时: ${timeout}ms`);
        reject(new Error(`连接超时（${timeout}ms），请检查服务器地址和端口是否正确`));
      }
    }, timeout);

    // 调试事件
    conn.on('debug', (message) => {
      console.log(`[SSH DEBUG] ${message}`);
    });

    conn.on('ready', () => {
      console.log(`[SSH] 连接成功，执行命令: ${command}`);
      conn.exec(command, (err, stream) => {
        if (err) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { conn.end(); } catch (e) { /* ignore */ }
            console.log(`[SSH] 执行错误: ${err.message}`);
            reject(new Error(`SSH 执行错误: ${err.message}`));
          }
          return;
        }

        stream.on('close', (code, signal) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { conn.end(); } catch (e) { /* ignore */ }
            const finalOutput = output || errorOutput || '命令执行完成';
            console.log(`[SSH] 执行完成，退出码: ${code || 0}`);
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
        try { conn.end(); } catch (e) { /* ignore */ }
        console.log(`[SSH] 连接错误: ${err.message}`);
        
        // 提供更友好的错误消息
        let errorMsg = err.message;
        if (err.message.includes('ECONNREFUSED')) {
          errorMsg = `无法连接到 ${host}:${port || 22}，连接被拒绝。请检查服务器地址和端口是否正确，以及服务器是否允许外部SSH连接。`;
        } else if (err.message.includes('ETIMEDOUT') || err.message.includes('Timed out')) {
          errorMsg = `连接 ${host}:${port || 22} 超时。请检查服务器地址是否正确，以及防火墙是否开放了SSH端口。`;
        } else if (err.message.includes('ENOTFOUND') || err.message.includes('getaddrinfo')) {
          errorMsg = `无法解析服务器地址 ${host}。请检查服务器地址是否正确。`;
        } else if (err.message.includes('authentication') || err.message.includes('denied')) {
          errorMsg = `认证失败。请检查用户名和密码（私钥）是否正确。`;
        }
        
        reject(new Error(errorMsg));
      }
    });

    conn.on('close', () => {
      console.log(`[SSH] 连接关闭`);
    });

    // 构建连接配置
    const connectConfig = {
      host,
      port: port || 22,
      username,
      // 连接超时（比整体超时短一些）
      readyTimeout: Math.min(timeout, 20000),
      // 跳过主机密钥检查
      hostVerifier: () => true,
      // 尝试保持连接
      keepaliveInterval: 0,
      // 算法配置
      algorithms: {
        kex: [
          'ecdh-sha2-nistp256',
          'ecdh-sha2-nistp384',
          'ecdh-sha2-nistp521',
          'diffie-hellman-group-exchange-sha256',
          'diffie-hellman-group14-sha256',
          'diffie-hellman-group14-sha1'
        ],
        cipher: [
          'aes128-ctr',
          'aes192-ctr',
          'aes256-ctr',
          'aes128-gcm@openssh.com',
          'aes256-gcm@openssh.com'
        ],
        serverHostKey: [
          'ssh-rsa',
          'ecdsa-sha2-nistp256',
          'ecdsa-sha2-nistp384',
          'ecdsa-sha2-nistp521',
          'ssh-ed25519',
          'rsa-sha2-256',
          'rsa-sha2-512'
        ],
        hmac: [
          'hmac-sha2-256',
          'hmac-sha2-512',
          'hmac-sha1'
        ]
      }
    };

    // 添加认证信息
    if (privateKey) {
      connectConfig.privateKey = privateKey;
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
      console.log(`[SSH] 正在连接...`);
      conn.connect(connectConfig);
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        console.log(`[SSH] 连接配置错误: ${err.message}`);
        reject(new Error(`连接配置错误: ${err.message}`));
      }
    }
  });
}

// 健康检查
app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'SSH 执行服务运行中', version: '1.3.0' });
});

// TCP 端口检测接口
app.post('/test_connection', async (req, res) => {
  const { host, port = 22, timeout = 5000 } = req.body;
  
  if (!host) {
    return res.status(400).json({ error: '缺少参数: host' });
  }
  
  console.log(`[TEST] 检测 ${host}:${port} 连通性...`);
  
  const startTime = Date.now();
  
  return new Promise((resolve) => {
    const socket = new net.Socket();
    
    socket.setTimeout(timeout);
    
    socket.on('connect', () => {
      const duration = Date.now() - startTime;
      console.log(`[TEST] ${host}:${port} 连接成功 (${duration}ms)`);
      socket.destroy();
      res.json({
        success: true,
        reachable: true,
        duration,
        message: `成功连接到 ${host}:${port}`
      });
      resolve();
    });
    
    socket.on('timeout', () => {
      console.log(`[TEST] ${host}:${port} 连接超时`);
      socket.destroy();
      res.status(500).json({
        success: false,
        reachable: false,
        error: '连接超时',
        message: `无法连接到 ${host}:${port}，可能是防火墙阻止或服务器不可达`
      });
      resolve();
    });
    
    socket.on('error', (err) => {
      const duration = Date.now() - startTime;
      console.log(`[TEST] ${host}:${port} 连接失败: ${err.message}`);
      res.status(500).json({
        success: false,
        reachable: false,
        error: err.message,
        message: `连接失败: ${err.message}`
      });
      resolve();
    });
    
    socket.connect(port, host);
  });
});

// SSH 执行接口
app.post('/ssh_execute', async (req, res) => {
  console.log(`[API] 收到 SSH 执行请求 from ${req.ip}`);
  
  try {
    // 简单的 API Key 验证
    const apiKey = req.headers['x-api-key'];
    const validApiKey = process.env.SSH_API_KEY || 'ssh-secret-2024-abc123';
    
    if (apiKey !== validApiKey) {
      console.log(`[API] API Key 无效`);
      return res.status(401).json({ error: '无效的 API Key' });
    }

    // 限流检查
    const clientId = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    if (!checkRateLimit(clientId)) {
      console.log(`[API] 请求过于频繁`);
      return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
    }

    const { host, port, username, password, privateKey, command, timeout } = req.body;

    console.log(`[API] 目标服务器: ${host}:${port || 22}, 用户: ${username}`);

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

    console.log(`[API] 执行成功`);
    res.json({
      success: true,
      output: result.output,
      exitCode: result.exitCode,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error(`[API] 执行失败: ${error.message}`);
    res.status(500).json({ 
      error: error.message || '执行失败',
      timestamp: new Date().toISOString(),
    });
  }
});

// 错误处理
app.use((err, req, res, next) => {
  console.error('[Error]', err);
  res.status(500).json({ error: '服务器内部错误' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`SSH 执行服务器运行在端口 ${PORT}`);
  console.log(`健康检查: http://localhost:${PORT}/`);
  console.log(`SSH 接口: POST http://localhost:${PORT}/ssh_execute`);
});

module.exports = app;
