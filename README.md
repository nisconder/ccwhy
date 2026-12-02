# ccwhy

同一个头文件，在 C 和 C++ 构建里可能采用不同的语言标准和宏。给 `ccwhy` 一个文件名和项目的 `compile_commands.json`，它会列出相关编译记录、每条记录的来源文件，以及能从参数里读出的设置。

## 试一遍

从 [GitHub Releases](https://github.com/nisconder/ccwhy/releases) 下载 ZIP，解压后进入含有 `bin` 的目录。需要 Node.js 20 或更高版本，无需安装依赖。

```sh
node bin/ccwhy.cjs --db examples/mixed src/widget.h
```

示例数据库分别用 `clang -std=c17 -DWIDGET_C=1` 和 `clang++ -std=c++20 -DWIDGET_CPP=1` 编译两个同名源文件。查询 `widget.h` 会得到 `INFERRED` 和两条候选记录。把末尾的文件名换成 `src/widget.cpp`，就会得到 `EXACT` 和一条 C++20 记录。这个例子对应 clangd 用户报告过的头文件语言判断问题。[用户案例](https://github.com/clangd/clangd/issues/519)

## 查询自己的项目

```sh
node /path/to/ccwhy/bin/ccwhy.cjs --db build src/main.cpp
node /path/to/ccwhy/bin/ccwhy.cjs --db build/compile_commands.json --json include/widget.h
```

`--db` 可以指向数据库文件或包含它的目录。省略时先查当前目录，再查当前目录的 `build/`。对于使用 CMake 的 Makefile 或 Ninja 项目，可在配置时加上 `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON` 生成数据库。[CMake 文档](https://cmake.org/cmake/help/latest/variable/CMAKE_EXPORT_COMPILE_COMMANDS.html)

| 结果 | 判断依据 |
| --- | --- |
| `EXACT` | 文件路径命中数据库。一个源文件有多条构建配置时，全部列出。 |
| `INFERRED` | 相对路径仅后缀匹配，或头文件需要借用源文件记录。每次输出给出采用的依据和候选。 |
| `NONE` | 没有找到记录或推断依据。 |

相对查询先按调用时的工作目录解析，再按数据库所在目录解析。数据库记录中的相对 `file` 按该记录的 `directory` 解析。为方便搬移示例，ccwhy 也接受相对 `directory`，以数据库所在目录为基准。

对没有直接记录的头文件，依次查找同目录同名源文件、其他目录的同名源文件、同目录其他源文件。首个有结果的层级会保留全部候选。这个顺序是一种文件名启发式；数据库没有记录的头文件实际被哪些翻译单元包含，仍需编译器或构建证据确认。

## 首版能解释哪些参数

- 支持 Clang/GCC 风格的 `arguments` 和常见的 `command` 写法，优先使用保留了参数边界的 `arguments`。[编译数据库规范](https://clang.llvm.org/docs/JSONCompilationDatabase.html)
- 展示编译器、显式语言标准、显式目标平台和头文件 sysroot，保留命令行中宏定义与取消定义的顺序。搜索目录带有 `quote`、`user` 或 `system` 等类别。
- 输出限于数据库里的显式参数。编译器默认目录、内建宏、最终选中的头文件和 IDE 额外注入的选项需要另行检查。遇到响应文件、动态 shell 或无法识别的编译器时，查看各记录的 `warnings`。工具只读取数据库，不运行其中的命令。
- `--json` 输出数据库、匹配依据及候选数组。退出码 `0` 表示找到记录（可能附警告），`1` 表示无匹配，`2` 表示用法或输入错误。

运行 `node --test` 可执行回归测试。后续规划包括按翻译单元核实真实头文件选择，以及补充编译器隐式设置的来源。
