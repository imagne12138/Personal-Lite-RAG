#!/usr/bin/env python3
"""
GraphRAG插入问题诊断脚本
用于诊断300KB文件插入超时问题
"""

import os
import sys
import time
import requests
import json
from pathlib import Path

def print_header(title):
    print("\n" + "="*60)
    print(f" {title}")
    print("="*60)

def test_health():
    """测试GraphRAG服务健康状态"""
    print_header("1. 测试GraphRAG服务健康状态")

    try:
        resp = requests.get("http://127.0.0.1:8001/health", timeout=10)
        print(f"✅ 健康检查: HTTP {resp.status_code}")
        if resp.status_code == 200:
            data = resp.json()
            print(f"   服务状态: {data.get('status')}")
            print(f"   服务版本: {data.get('version')}")
            print(f"   可用端点: {len(data.get('endpoints', []))}个")
            return True
        else:
            print(f"❌ 健康检查失败: {resp.text}")
            return False
    except Exception as e:
        print(f"❌ 健康检查异常: {e}")
        return False

def test_small_insert():
    """测试小文本插入"""
    print_header("2. 测试小文本插入")

    test_text = "这是一个小测试文档，用于验证GraphRAG插入功能。" * 5

    try:
        start = time.time()
        resp = requests.post(
            "http://127.0.0.1:8001/insert",
            json={"text": test_text, "knowledge_base": "diagnose_kb"},
            timeout=60
        )
        elapsed = time.time() - start

        print(f"📊 插入耗时: {elapsed:.2f}秒")
        print(f"📊 响应状态: HTTP {resp.status_code}")

        if resp.status_code == 200:
            data = resp.json()
            if data.get("success"):
                print(f"✅ 小文本插入成功: {data.get('message')}")
                return True
            else:
                print(f"❌ 小文本插入失败: {data.get('error')}")
                return False
        else:
            print(f"❌ HTTP错误: {resp.text}")
            return False

    except Exception as e:
        print(f"❌ 小文本插入异常: {e}")
        return False

def test_load_file_small():
    """测试小文件加载"""
    print_header("3. 测试小文件加载")

    # 创建测试小文件
    test_file = "test_small_diagnose.txt"
    content = "这是一个小测试文件内容，用于验证GraphRAG load_file功能。\n" * 20

    try:
        with open(test_file, 'w', encoding='utf-8') as f:
            f.write(content)

        file_size = os.path.getsize(test_file)
        print(f"📄 测试文件: {test_file} ({file_size}字节)")

        start = time.time()
        resp = requests.post(
            "http://127.0.0.1:8001/load_file",
            json={
                "file_path": os.path.abspath(test_file),
                "knowledge_base": "diagnose_kb"
            },
            timeout=120
        )
        elapsed = time.time() - start

        print(f"📊 load_file耗时: {elapsed:.2f}秒")
        print(f"📊 响应状态: HTTP {resp.status_code}")

        if resp.status_code == 200:
            data = resp.json()
            if data.get("success"):
                print(f"✅ 小文件加载成功: {data.get('message')}")
                result = True
            else:
                print(f"❌ 小文件加载失败: {data.get('error')}")
                result = False
        else:
            print(f"❌ HTTP错误: {resp.text}")
            result = False

        # 检查状态
        status_resp = requests.get("http://127.0.0.1:8001/status/diagnose_kb", timeout=10)
        if status_resp.status_code == 200:
            status_data = status_resp.json()
            if status_data.get("success"):
                print(f"📊 知识库状态: {status_data.get('file_count')}个文件, {status_data.get('total_size_bytes')}字节")

        # 清理
        os.remove(test_file)
        return result

    except Exception as e:
        print(f"❌ 小文件加载异常: {e}")
        if os.path.exists(test_file):
            os.remove(test_file)
        return False

def test_chunked_insert(file_path):
    """测试分块插入实际文件"""
    print_header("4. 测试分块插入实际文件")

    if not os.path.exists(file_path):
        print(f"❌ 文件不存在: {file_path}")
        return False

    file_size = os.path.getsize(file_path)
    file_size_mb = file_size / (1024 * 1024)

    print(f"📄 目标文件: {file_path}")
    print(f"📊 文件大小: {file_size}字节 ({file_size_mb:.2f}MB)")

    # 读取文件内容
    try:
        with open(file_path, 'r', encoding='utf-8', errors='ignore') as f:
            content = f.read()

        print(f"📊 文本长度: {len(content)}字符")
        print(f"📊 预估分块数: {max(1, len(content) // 5000)}块 (按5KB每块)")

        # 测试前1000字符
        test_chunk = content[:1000]
        print(f"\n🔬 测试前1000字符插入...")

        start = time.time()
        resp = requests.post(
            "http://127.0.0.1:8001/insert",
            json={"text": test_chunk, "knowledge_base": "diagnose_kb"},
            timeout=60
        )
        elapsed = time.time() - start

        print(f"📊 测试插入耗时: {elapsed:.2f}秒")

        if resp.status_code == 200:
            data = resp.json()
            if data.get("success"):
                print(f"✅ 前1000字符插入成功")
                return True
            else:
                print(f"❌ 前1000字符插入失败: {data.get('error')}")
                return False
        else:
            print(f"❌ HTTP错误: {resp.text}")
            return False

    except Exception as e:
        print(f"❌ 分块插入测试异常: {e}")
        return False

def test_direct_load_file(file_path):
    """直接测试load_file端点"""
    print_header("5. 直接测试load_file端点")

    if not os.path.exists(file_path):
        print(f"❌ 文件不存在: {file_path}")
        return False

    print(f"📄 测试文件: {file_path}")
    print(f"📊 文件大小: {os.path.getsize(file_path)}字节")

    try:
        print(f"⏳ 开始load_file测试（超时300秒）...")
        start = time.time()

        resp = requests.post(
            "http://127.0.0.1:8001/load_file",
            json={
                "file_path": os.path.abspath(file_path),
                "knowledge_base": "diagnose_kb"
            },
            timeout=300
        )
        elapsed = time.time() - start

        print(f"📊 load_file耗时: {elapsed:.2f}秒")
        print(f"📊 响应状态: HTTP {resp.status_code}")

        if resp.status_code == 200:
            data = resp.json()
            print(f"📊 响应数据: {json.dumps(data, ensure_ascii=False, indent=2)}")
            return data.get("success", False)
        else:
            print(f"❌ HTTP错误: {resp.text}")
            return False

    except requests.exceptions.Timeout:
        print(f"❌ load_file超时（300秒）")
        return False
    except Exception as e:
        print(f"❌ load_file异常: {e}")
        return False

def check_graphrag_data_dir():
    """检查GraphRAG数据目录"""
    print_header("6. 检查GraphRAG数据目录")

    # 可能的目录
    possible_dirs = [
        "./graphrag_data",
        "../graphrag_data",
        "../../graphrag_data",
        "E:/DL_Codes_study/NLP_LLM_codes_and_projects/lesson-21-llm_kg&GraphRAG/5-graph增强检索/graphrag/nano-graphrag-main/graphrag_data"
    ]

    for dir_path in possible_dirs:
        if os.path.exists(dir_path):
            print(f"📁 找到GraphRAG数据目录: {os.path.abspath(dir_path)}")

            # 列出子目录
            for item in os.listdir(dir_path):
                item_path = os.path.join(dir_path, item)
                if os.path.isdir(item_path):
                    file_count = len([f for f in os.listdir(item_path) if os.path.isfile(os.path.join(item_path, f))])
                    print(f"   ├─ {item}/ (知识库, {file_count}个文件)")
                else:
                    print(f"   ├─ {item}")

            return True

    print(f"❌ 未找到GraphRAG数据目录")
    return False

def main():
    """主诊断函数"""
    print("🔍 GraphRAG插入问题诊断工具")
    print("   诊断300KB文件插入超时问题")

    # 检查参数
    if len(sys.argv) > 1:
        target_file = sys.argv[1]
    else:
        target_file = input("请输入要诊断的文件路径（直接回车跳过文件测试）: ").strip()
        if not target_file:
            target_file = None

    # 执行诊断步骤
    results = []

    results.append(("服务健康", test_health()))
    results.append(("小文本插入", test_small_insert()))
    results.append(("小文件加载", test_load_file_small()))

    if target_file and os.path.exists(target_file):
        results.append(("分块插入测试", test_chunked_insert(target_file)))
        results.append(("直接load_file测试", test_direct_load_file(target_file)))
    else:
        print("\n⚠️  跳过文件测试（未提供有效文件路径）")

    results.append(("数据目录检查", check_graphrag_data_dir()))

    # 汇总结果
    print_header("诊断结果汇总")

    success_count = sum(1 for _, success in results if success)
    total_count = len(results)

    print(f"📊 总测试项: {total_count}")
    print(f"✅ 通过项: {success_count}")
    print(f"❌ 失败项: {total_count - success_count}")

    print("\n详细结果:")
    for name, success in results:
        status = "✅ 通过" if success else "❌ 失败"
        print(f"  {status} - {name}")

    # 建议
    print_header("建议")

    if success_count == total_count:
        print("🎉 所有测试通过，GraphRAG服务正常")
        print("💡 问题可能出现在RAG项目的集成代码中")
        print("   建议检查 server/knowledge.py 中的同步逻辑")
    else:
        print("🔧 发现以下问题:")

        failed_tests = [name for name, success in results if not success]
        for test in failed_tests:
            print(f"   • {test} 测试失败")

        print("\n💡 建议:")
        print("   1. 检查GraphRAG服务日志")
        print("   2. 检查网络连接和防火墙")
        print("   3. 尝试重启GraphRAG服务")
        print("   4. 使用分块插入代替load_file")

        if "直接load_file测试" in failed_tests and "分块插入测试" not in failed_tests:
            print("   5. load_file端点可能有问题，但分块插入正常")
            print("     建议修改 inserter.py 使用分块插入")

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n\n⚠️  诊断被用户中断")
    except Exception as e:
        print(f"\n❌ 诊断过程异常: {e}")
        import traceback
        traceback.print_exc()