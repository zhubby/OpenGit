/**
 * [INPUT]: 隔离实例通过回环地址投递的本地测试邮件。
 * [OUTPUT]: 仅内存中可查的原文、指定测试地址的拒收响应、动态端口和关闭方法。
 * [POS]: 账号及通知邮件真实验收共用设施，不转发或落盘。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createServer, type Socket } from "node:net";

export async function receiver(rejectRecipient?: string) {
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setEncoding("utf8");
    socket.write("220 localhost ESMTP\r\n");
    let buffer = "";
    let data: string[] | null = null;
    socket.on("data", chunk => {
      buffer += chunk;
      while (buffer.includes("\r\n")) {
        const end = buffer.indexOf("\r\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === ".") {
            messages.push(data.join("\n"));
            data = null;
            socket.write("250 accepted\r\n");
          } else data.push(line);
        } else if (rejectRecipient && line === `RCPT TO:<${rejectRecipient}>`) {
          socket.write("550 private relay detail\r\n");
        } else if (line === "DATA") {
          data = [];
          socket.write("354 send message\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 localhost\r\n");
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No SMTP test port.");
  return {
    port: address.port,
    messages,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
