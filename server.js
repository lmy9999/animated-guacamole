// SSH 执行服务器 - 独立 Node.js 服务
// 部署方式：Vercel、Railway、Render、或自己的 VPS

const express = require('express');
const cors = require('cors');
const { exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const os = require('os');

const execAsync = promisify(exec);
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

// 执行 SSH 命令
async function executeSSHCommand(host, port, username, password, privateKey, command, timeout = 30000) {
  const sshArgs = [
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'ConnectTimeout=30',
    '-p', port.toString(),
  ];

  if (command) {
    sshArgs.push(`${username}@${host}`, command);
  } else {
    sshArgs.push(`${username}@${host}`, 'echo "connection_ok"');
  }

  let fullCommand;

  if (privateKey) {
    // 使用私钥认证
    const tempKeyPath = path.join(os.tmpdir(), `ssh_key_${Date.now()}_${Math.random().toString(36).slice(2)}.pem`);
    fs.writeFileSync(tempKeyPath, privateKey, { mode: 0o600 });
    
    fullCommand = `ssh -i "${tempKeyPath}" ${sshArgs.map(a => a.includes(' ') ? `"${a}"` : a).join(' ')}`;
    
    // 5秒后删除临时密钥文件
    setTimeout(() => {
      try { fs.unlinkSync(tempKeyPath); } catch { /* ignore */ }
    }, 5000);
  } else if (password) {
    // 使用 sshpass + 密码认证
    fullCommand = `sshpass -p "${password}" ssh ${sshArgs.map(a => a.includes(' ') ? `"${a}"` : a).join(' ')}`;
  } else {
    throw new Error('未提供认证方式');
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`命令执行超时（${timeout}ms）`));
    }, timeout);

    exec(fullCommand, { timeout, maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
      clearTimeout(timer);
      
      if (error && !stdout) {
        const errMsg = stderr || error.message;
        if (errMsg.includes('Connection refused') || errMsg.includes('No route to host')) {
          reject(new Error('服务器连接失败，请检查主机地址和端口'));
        } else if (errMsg.includes('Permission denied')) {
          reject(new Error('认证失败，请检查用户名、密码或私钥'));
        } else if (errMsg.includes('Host key verification failed')) {
          reject(new Error('主机密钥验证失败'));
        } else if (errMsg.includes('sshpass: command not found')) {
          reject(new Error('服务器未安装 sshpass，请使用私钥认证'));
        } else {
          reject(new Error(`SSH 执行错误: ${errMsg}`));
        }
      } else {
        const output = stdout || stderr || '命令执行完成';
        resolve({ output: output.trim(), exitCode: error?.code || 0 });
      }
    });
  });
}

// 健康检查
app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'SSH 执行服务运行中' });
});

// SSH 执行接口
app.post('/ssh_execute', async (req, res) => {
  try {
    // 简单的 API Key 验证（从环境变量读取）
    const apiKey = req.headers['x-api-key'];
    const validApiKey = process.env.SSH_API_KEY || 'your-secret-api-key';
    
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
