#include <opencv2/core.hpp>
#include <cstdio>
#include <mutex>
#include <thread>
#include <set>
#include <emscripten.h>
void counts(){EM_ASM({console.log("PThread running="+Object.keys(PThread.pthreads).length+" unused="+PThread.unusedWorkers.length);});}
int main(){
 printf("hardware=%u cpus=%d cvthreads=%d\n",std::thread::hardware_concurrency(), cv::getNumberOfCPUs(),cv::getNumThreads());
 counts(); std::mutex m;std::set<std::thread::id> ids;
 cv::parallel_for_(cv::Range(0,256),[&](const cv::Range& r){std::lock_guard l(m);ids.insert(std::this_thread::get_id());});
 counts(); printf("actualParallelUnique=%zu\n",ids.size());
 cv::setNumThreads(4); printf("cvthreadsCap=%d\n",cv::getNumThreads()); counts(); cv::parallel_for_(cv::Range(0,256),[](const cv::Range& r){}); counts();
 return 0;
}
