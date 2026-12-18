/**
 * [INPUT]: 只读示例值及显示开关。
 * [OUTPUT]: 令牌样式预览与本地工作区入口，不接收或发送凭据。
 * [POS]: 登录原型的交互边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { Button } from "./ui/button";

export function LoginForm() {
  const [show, setShow] = useState(false);
  return (
    <div className="space-y-4">
      <label htmlFor="example-token" className="section-label text-muted-foreground">Sample personal token</label>
      <div className="flex items-center border border-border bg-background p-1 focus-within:border-primary">
        <input id="example-token" value="demo_alice" autoComplete="off" readOnly type={show ? "text" : "password"}
          className="min-w-0 flex-1 bg-transparent px-3 text-sm focus:outline-none" />
        <Button variant="ghost" aria-pressed={show} onClick={() => setShow(!show)}>
          {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}{show ? "Hide" : "Show"}
        </Button>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        This preview uses sample data. It cannot accept a real token.
      </p>
      <Button asChild className="h-11 w-full text-sm">
        <Link href="/">Open demo workspace <ArrowRight aria-hidden /></Link>
      </Button>
    </div>
  );
}
